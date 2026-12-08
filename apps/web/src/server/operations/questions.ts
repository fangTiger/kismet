import { randomUUID } from 'node:crypto';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import {
  allowedMarketImage,
  marketImageHosts,
  questionInputSchema,
} from 'kismet-api';
import { keccak256, stringToHex, type Address, type Hash } from 'viem';
import type { z } from 'zod';
import type { Database, DatabaseTransaction } from '../db/client';
import { auditLog, pendingTx, questionBank } from '../db/schema';
import { OperationError } from './errors';
import {
  preflightQuestions,
  readQuestionPage,
  type BatchAction,
  type BatchInput,
  type ListInput,
} from './question-batch';

export { questionInputSchema };

export type QuestionInput = z.output<typeof questionInputSchema>;
export type BankQuestion = typeof questionBank.$inferSelect;

export function serializeQuestion(question: BankQuestion) {
  return {
    ...question,
    otSeed: question.otSeed.toString(),
    maxSeedSpend: question.maxSeedSpend.toString(),
  };
}

export function approvalKey(id: string) {
  return `approve:open:${id}`;
}

export function openKey(id: string) {
  return `open:${id}`;
}

export function createQuestionBank({
  db,
  chainId,
  tick,
  titleUsed,
  seedBalance,
  now = () => new Date(),
  withWalletLock = (task) => task(),
  verifyLease,
}: {
  db: Database;
  chainId: number;
  tick: () => Promise<bigint>;
  titleUsed: (hash: Hash) => Promise<boolean>;
  seedBalance?: () => Promise<bigint>;
  now?: () => Date;
  withWalletLock?: <T>(task: () => Promise<T>) => Promise<T>;
  verifyLease?: (tx: DatabaseTransaction) => Promise<void>;
}) {
  function isEditable(
    ids: string[],
    statuses: BankQuestion['status'][] = ['draft', 'scheduled', 'failed'],
  ) {
    return and(
      inArray(questionBank.id, ids),
      inArray(questionBank.status, statuses),
      sql`not exists (
        select 1 from ${pendingTx} where ${pendingTx.businessKey} in (
          'open:' || ${questionBank.id}, 'approve:open:' || ${questionBank.id}
        )
      )`,
    );
  }

  function imageAllowed(uri: string) {
    return Boolean(
      allowedMarketImage(uri, marketImageHosts(process.env.MARKET_IMAGE_HOSTS)),
    );
  }

  function preflight(input: BatchInput) {
    return preflightQuestions(input, {
      db,
      tick,
      titleUsed,
      seedBalance,
      now,
      imageAllowed,
    });
  }

  async function writeBatch<T>(work: (tx: DatabaseTransaction) => Promise<T>) {
    try {
      return await db.transaction(async (tx) => {
        await verifyLease?.(tx);
        return work(tx);
      });
    } catch (error) {
      let cause: unknown = error;
      while (cause && typeof cause === 'object') {
        if ('code' in cause && cause.code === '23505')
          throw new OperationError(409, '题库内已存在相同链上标题');
        cause = 'cause' in cause ? cause.cause : undefined;
      }
      throw error;
    }
  }

  function ensureComplete(
    report: Awaited<ReturnType<typeof preflight>>,
    size: number,
  ) {
    if (report.valid.length === size) return;
    const failed = report.preview.rows.filter(({ errors }) => errors.length);
    throw new OperationError(
      409,
      `题目预检未通过，请重新检查第 ${failed.map(({ number }) => number).join('、')} 行`,
    );
  }

  async function recordBatch(
    tx: DatabaseTransaction,
    actor: Address,
    action: string,
    rows: BankQuestion[],
    sourceIds?: string[],
  ) {
    await tx.insert(auditLog).values({
      chainId,
      actor,
      action: `question.batch.${action}`,
      params: {
        ids: rows.map(({ id }) => id),
        items: rows.map(serializeQuestion),
        sourceIds,
      },
    });
  }

  return {
    async getQuestion(id: string) {
      const [row] = await db
        .select()
        .from(questionBank)
        .where(eq(questionBank.id, id));
      return row && serializeQuestion(row);
    },
    async listQuestions() {
      return (
        await db
          .select()
          .from(questionBank)
          .orderBy(desc(questionBank.createdAt))
      ).map(serializeQuestion);
    },
    async listQuestionPage(input: ListInput) {
      const { rows, ...page } = await readQuestionPage(db, input);
      return { ...page, items: rows.map(serializeQuestion) };
    },
    async previewQuestions(input: BatchInput) {
      return (await preflight(input)).preview;
    },
    async importQuestions(actor: Address, input: BatchInput) {
      return withWalletLock(async () => {
        const report = await preflight(input);
        ensureComplete(report, input.rows.length);
        return writeBatch(async (tx) => {
          const at = now();
          if (
            input.status === 'scheduled' &&
            report.valid.some(({ input: item }) => item.opensAt <= at)
          )
            throw new OperationError(409, '部分题目的开盘时间已过，请重新预检');
          const rows = await tx
            .insert(questionBank)
            .values(
              report.valid.map(({ input: item }) => ({
                ...item,
                id: randomUUID(),
              })),
            )
            .returning();
          await recordBatch(tx, actor, 'create', rows);
          return { items: rows.map(serializeQuestion) };
        });
      });
    },
    async actOnQuestions(actor: Address, { action, ids }: BatchAction) {
      return withWalletLock(async () => {
        if (action === 'copy') {
          const source = await db
            .select()
            .from(questionBank)
            .where(inArray(questionBank.id, ids));
          if (source.length !== ids.length)
            throw new OperationError(409, '部分来源题目已不存在');
          const copies = ids.map((id) => {
            const item = serializeQuestion(
              source.find((row) => row.id === id)!,
            );
            const suffix = ` [copy ${randomUUID()}]`;
            const title = Buffer.from(item.chainTitle)
              .subarray(0, 1000 - suffix.length)
              .toString()
              .replace(/\uFFFD$/, '');
            return {
              ...item,
              chainTitle: title + suffix,
              opensAt: item.opensAt.toISOString(),
              closesAt: item.closesAt.toISOString(),
            };
          });
          const report = await preflight({ rows: copies, status: 'draft' });
          ensureComplete(report, ids.length);
          return writeBatch(async (tx) => {
            const locked = await tx
              .select({
                id: questionBank.id,
                updatedAt: questionBank.updatedAt,
              })
              .from(questionBank)
              .where(inArray(questionBank.id, ids))
              .orderBy(questionBank.id)
              .for('update');
            if (
              locked.length !== ids.length ||
              locked.some(
                ({ id, updatedAt }) =>
                  source.find((row) => row.id === id)?.updatedAt.getTime() !==
                  updatedAt.getTime(),
              )
            )
              throw new OperationError(409, '来源题目已更新，请刷新列表');
            const rows = await tx
              .insert(questionBank)
              .values(
                report.valid.map(({ input }) => ({
                  ...input,
                  id: randomUUID(),
                })),
              )
              .returning();
            await recordBatch(tx, actor, action, rows, ids);
            return { ids: rows.map(({ id }) => id) };
          });
        }
        const changedAt = now();
        if (action === 'scheduled') {
          const current = await db
            .select()
            .from(questionBank)
            .where(isEditable(ids, ['draft', 'failed']));
          if (current.length !== ids.length)
            throw new OperationError(409, '所选题目无法设为待开市');
          const rows = current.map((row) => ({
            ...serializeQuestion(row),
            opensAt: row.opensAt.toISOString(),
            closesAt: row.closesAt.toISOString(),
          }));
          ensureComplete(
            await preflightQuestions(
              { rows, status: 'scheduled' },
              {
                db,
                tick,
                titleUsed,
                now,
                imageAllowed,
                // 题目已在库中，校验排除自身，其余约束和导入相同。
                existingIds: ids,
              },
            ),
            ids.length,
          );
          return writeBatch(async (tx) => {
            const selected = await tx
              .select({
                id: questionBank.id,
                updatedAt: questionBank.updatedAt,
              })
              .from(questionBank)
              .where(isEditable(ids, ['draft', 'failed']))
              .orderBy(questionBank.id)
              .for('update');
            if (
              selected.length !== ids.length ||
              selected.some(
                ({ id, updatedAt }) =>
                  current.find((row) => row.id === id)?.updatedAt.getTime() !==
                  updatedAt.getTime(),
              )
            )
              throw new OperationError(409, '题目状态已变化，请刷新列表');
            const at = now();
            if (current.some(({ opensAt }) => opensAt <= at))
              throw new OperationError(409, '待开市题目必须安排在未来');
            const changed = await tx
              .update(questionBank)
              .set({ status: action, updatedAt: at })
              .where(isEditable(ids, ['draft', 'failed']))
              .returning();
            if (changed.length !== ids.length)
              throw new OperationError(409, '题目已开始开市');
            await recordBatch(tx, actor, action, changed);
            return { ids };
          });
        }
        return writeBatch(async (tx) => {
          const rows =
            action === 'delete'
              ? await tx
                  .delete(questionBank)
                  .where(isEditable(ids, ['draft']))
                  .returning()
              : await tx
                  .update(questionBank)
                  .set({ status: action, updatedAt: changedAt })
                  .where(isEditable(ids, ['scheduled']))
                  .returning();
          if (rows.length !== ids.length)
            throw new OperationError(409, '部分题目的状态不允许执行此操作');
          await recordBatch(tx, actor, action, rows);
          return { ids };
        });
      });
    },
    async saveQuestion(actor: Address, input: QuestionInput, id?: string) {
      return withWalletLock(async () => {
        const changedAt = now();
        if (input.imageUri && !imageAllowed(input.imageUri))
          throw new OperationError(400, '图片地址不在允许的 HTTPS 主机名单内');
        if (
          input.opensAt >= input.closesAt ||
          (input.status === 'scheduled' && input.opensAt <= changedAt)
        )
          throw new OperationError(
            400,
            '开盘与截止时间无效，待开市题目必须安排在未来',
          );
        const [curveTick, used] = await Promise.all([
          tick(),
          titleUsed(keccak256(stringToHex(input.chainTitle))),
        ]);
        if (input.otSeed % curveTick !== 0n)
          throw new OperationError(400, '种子 OT 数量必须是曲线 tick 的整数倍');
        if (used) throw new OperationError(409, '链上标题已使用');

        return writeBatch(async (tx) => {
          const [row] = id
            ? await tx
                .update(questionBank)
                .set({ ...input, updatedAt: changedAt })
                .where(isEditable([id]))
                .returning()
            : await tx
                .insert(questionBank)
                .values({ ...input, id: randomUUID() })
                .returning();
          if (!row)
            throw new OperationError(409, '题目不存在、已开始开市或已开市');
          const result = serializeQuestion(row);
          await tx.insert(auditLog).values({
            chainId,
            actor,
            action: id ? 'question.update' : 'question.create',
            params: result,
          });
          return result;
        });
      });
    },
    async deleteQuestion(actor: Address, id: string) {
      return withWalletLock(() =>
        db.transaction(async (tx) => {
          await verifyLease?.(tx);
          const [row] = await tx
            .delete(questionBank)
            .where(isEditable([id]))
            .returning();
          if (!row)
            throw new OperationError(409, '题目不存在、已开始开市或已开市');
          await tx.insert(auditLog).values({
            chainId,
            actor,
            action: 'question.delete',
            params: serializeQuestion(row),
          });
        }),
      );
    },
  };
}
