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
  now = () => new Date(),
  withWalletLock = (task) => task(),
  verifyLease,
}: {
  db: Database;
  chainId: number;
  tick: () => Promise<bigint>;
  titleUsed: (hash: Hash) => Promise<boolean>;
  now?: () => Date;
  withWalletLock?: <T>(task: () => Promise<T>) => Promise<T>;
  verifyLease?: (tx: DatabaseTransaction) => Promise<void>;
}) {
  function isEditable(id: string) {
    return and(
      eq(questionBank.id, id),
      inArray(questionBank.status, ['draft', 'scheduled', 'failed']),
      sql`not exists (
        select 1 from ${pendingTx} where ${pendingTx.businessKey} in (${openKey(id)}, ${approvalKey(id)})
      )`,
    );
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
    async saveQuestion(actor: Address, input: QuestionInput, id?: string) {
      return withWalletLock(async () => {
        const changedAt = now();
        if (
          input.imageUri &&
          !allowedMarketImage(
            input.imageUri,
            marketImageHosts(process.env.MARKET_IMAGE_HOSTS),
          )
        )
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

        try {
          return await db.transaction(async (tx) => {
            await verifyLease?.(tx);
            const [row] = id
              ? await tx
                  .update(questionBank)
                  .set({ ...input, updatedAt: changedAt })
                  .where(isEditable(id))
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
        } catch (error) {
          let cause: unknown = error;
          while (cause && typeof cause === 'object') {
            if ('code' in cause && cause.code === '23505')
              throw new OperationError(409, '题库内已存在相同链上标题');
            cause = 'cause' in cause ? cause.cause : undefined;
          }
          throw error;
        }
      });
    },
    async deleteQuestion(actor: Address, id: string) {
      return withWalletLock(() =>
        db.transaction(async (tx) => {
          await verifyLease?.(tx);
          const [row] = await tx
            .delete(questionBank)
            .where(isEditable(id))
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
