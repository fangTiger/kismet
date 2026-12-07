import { and, eq, lte, or, sql } from 'drizzle-orm';
import { ftControllerV2Abi, kismetAdaptorAbi } from 'kismet-sdk';
import type { PendingTransaction } from 'kismet-sdk/server';
import {
  BaseError,
  ContractFunctionRevertedError,
  encodeFunctionData,
  erc20Abi,
  isAddressEqual,
  isHash,
  keccak256,
  parseEventLogs,
  stringToHex,
  type Address,
  type Hash,
  type PublicClient,
} from 'viem';
import { z } from 'zod';
import type { Database } from '../db/client';
import {
  auditLog,
  pendingTx,
  questionBank,
  questions,
  transactionAttempts,
} from '../db/schema';
import { OperationError } from './errors';
import {
  approvalKey,
  openKey,
  uintAmount,
  type BankQuestion,
} from './questions';
import type { OperationsSender, ReportAlert } from './sender';

const TIMEOUT_SECONDS = 7n * 86_400n;
const MAX_CORRECTIONS = 3n;
const questionIdSchema = z
  .string()
  .refine(isHash)
  .transform((value) => value.toLowerCase() as Hash);
export const resolutionInputSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('resolve'),
    questionId: questionIdSchema,
    answer: uintAmount,
    evidenceUri: z.string().trim().min(1).max(4096),
  }),
  z.object({ action: z.literal('unresolve'), questionId: questionIdSchema }),
]);
export const resolutionConfirmationSchema = z.object({
  fingerprint: questionIdSchema,
});
export type ResolutionInput = z.output<typeof resolutionInputSchema>;
export type ResolutionConfirmation = z.output<
  typeof resolutionConfirmationSchema
>;

export interface ResolutionState {
  timestamp: bigint;
  end: bigint;
  outcomes: bigint;
  answer: bigint;
  resolvedAt: bigint;
  lastUnresolvedAt: bigint;
  correctionCount: bigint;
  disputeWindow: bigint;
  finalised: boolean;
}

export function assertResolutionAllowed(
  state: ResolutionState,
  input: ResolutionInput,
) {
  if (state.outcomes < 2n || state.outcomes > 32n)
    throw new OperationError(404, '市场题目不存在');
  if (state.finalised || state.timestamp < state.end)
    throw new OperationError(409, '市场未截止或已终裁');
  if (input.action === 'unresolve') {
    if (state.answer === 0n)
      throw new OperationError(409, '当前没有可撤销的判定');
    if (state.correctionCount >= MAX_CORRECTIONS)
      throw new OperationError(409, '改判次数已用尽，不能撤销');
    return;
  }
  const { answer } = input;
  if (
    answer <= 0n ||
    answer >= 1n << state.outcomes ||
    (answer & (answer - 1n)) !== 0n
  )
    throw new OperationError(400, '答案必须是市场内的单一获胜位掩码');
  if (answer === state.answer)
    throw new OperationError(409, '判定答案与当前链上答案相同');
  if (state.resolvedAt !== 0n && state.correctionCount >= MAX_CORRECTIONS)
    throw new OperationError(409, '改判次数已用尽');
}

export function canTimeout(state: ResolutionState) {
  return (
    state.outcomes >= 2n &&
    state.outcomes <= 32n &&
    !state.finalised &&
    state.answer === 0n &&
    state.timestamp >= state.end + TIMEOUT_SECONDS &&
    state.timestamp >= state.lastUnresolvedAt + state.disputeWindow
  );
}

function serializableResolution(input: ResolutionInput) {
  const { action, questionId } = input;
  return action === 'unresolve'
    ? { action, questionId }
    : {
        action,
        questionId,
        answer: input.answer.toString(),
        evidenceUri: input.evidenceUri,
      };
}

function describeResolution(
  input: ResolutionInput,
  state: ResolutionState,
  sequence: number,
) {
  const params = serializableResolution(input);
  const snapshot = {
    currentAnswer: state.answer.toString(),
    lastResolvedAt: state.resolvedAt.toString(),
    lastUnresolvedAt: state.lastUnresolvedAt.toString(),
    correctionsUsed: Number(state.correctionCount),
    disputeWindowSeconds: state.disputeWindow.toString(),
  };
  return {
    params,
    snapshot,
    confirmation: {
      fingerprint: keccak256(
        stringToHex(JSON.stringify([params, snapshot, sequence])),
      ),
    },
  };
}

function transactionHash(record?: PendingTransaction) {
  return (
    record?.receipt?.transactionHash ?? record?.attempts.at(-1)?.hash ?? null
  );
}

export function createMarketOperations({
  db,
  rpc,
  chainId,
  addresses,
  collateral,
  sender,
  report,
  openLeadSeconds = 7_200,
}: {
  db: Database;
  rpc: Pick<PublicClient, 'getBlock' | 'readContract' | 'simulateContract'>;
  chainId: number;
  addresses: { adaptor: Address; controller: Address; curve: Address };
  collateral: Address;
  sender?: OperationsSender;
  report: ReportAlert;
  openLeadSeconds?: number;
}) {
  if (!Number.isSafeInteger(openLeadSeconds) || openLeadSeconds <= 0)
    throw new RangeError('开市提前量必须为正整数秒');
  const adaptor = {
    address: addresses.adaptor,
    abi: kismetAdaptorAbi,
  } as const;
  const controller = {
    address: addresses.controller,
    abi: ftControllerV2Abi,
  } as const;
  const token = { address: collateral, abi: erc20Abi } as const;

  function wallet() {
    if (!sender) throw new OperationError(503, '当前部署未配置运营交易发送器');
    return sender;
  }

  async function readState(questionId: Hash): Promise<ResolutionState> {
    const block = await rpc.getBlock();
    const at = { args: [questionId], blockNumber: block.number } as const;
    const [
      end,
      outcomes,
      answer,
      finalised,
      resolvedAt,
      lastUnresolvedAt,
      correctionCount,
      disputeWindow,
    ] = await Promise.all([
      rpc.readContract({ ...controller, ...at, functionName: 'getOutcomeEnd' }),
      rpc.readContract({
        ...controller,
        ...at,
        functionName: 'getNumOutcomes',
      }),
      rpc.readContract({
        ...controller,
        ...at,
        functionName: 'getOutcomeAnswer',
      }),
      rpc.readContract({ ...controller, ...at, functionName: 'isFinalised' }),
      rpc.readContract({ ...adaptor, ...at, functionName: 'resolvedAt' }),
      rpc.readContract({ ...adaptor, ...at, functionName: 'lastUnresolvedAt' }),
      rpc.readContract({ ...adaptor, ...at, functionName: 'correctionCount' }),
      rpc.readContract({
        ...adaptor,
        blockNumber: block.number,
        functionName: 'DISPUTE_WINDOW',
      }),
    ]);
    return {
      timestamp: block.timestamp,
      end,
      outcomes,
      answer,
      finalised,
      resolvedAt,
      lastUnresolvedAt,
      correctionCount,
      disputeWindow,
    };
  }

  async function failOpen(
    question: BankQuestion,
    message: string,
    txHash: Hash | null = null,
  ) {
    await db.transaction(async (tx) => {
      await wallet().verifyLease(tx);
      const changed = await tx
        .update(questionBank)
        .set({ status: 'failed', txHash, updatedAt: new Date() })
        .where(
          and(
            eq(questionBank.id, question.id),
            eq(questionBank.status, 'scheduled'),
          ),
        )
        .returning();
      if (changed.length)
        await tx.insert(auditLog).values({
          chainId,
          action: 'market.open.failed',
          params: { id: question.id, message },
          txHash,
        });
    });
    await report({
      level: 'warning',
      type: 'market-open-failed',
      subject: question.id,
      details: { message, txHash },
    });
  }

  async function finishOpen(
    question: BankQuestion,
    record: PendingTransaction,
  ) {
    if (record.status === 'pending') return false;
    const txHash = transactionHash(record);
    if (record.status === 'reverted') {
      await failOpen(question, '开市交易执行失败', txHash);
      return false;
    }
    const created = parseEventLogs({
      abi: ftControllerV2Abi,
      eventName: 'CreateNewMarket',
      logs: record.receipt?.logs ?? [],
    }).find((event) => isAddressEqual(event.address, controller.address));
    if (!created)
      throw new Error('开市回执缺少 Controller 的 CreateNewMarket 事件');
    const { market, questionId } = created.args;
    await db.transaction(async (tx) => {
      await wallet().verifyLease(tx);
      const changed = await tx
        .update(questionBank)
        .set({
          status: 'opened',
          market: market.toLowerCase() as Address,
          questionId,
          txHash,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(questionBank.id, question.id),
            eq(questionBank.status, 'scheduled'),
          ),
        )
        .returning();
      if (changed.length)
        await tx.insert(auditLog).values({
          chainId,
          action: 'market.open',
          params: { id: question.id, market, questionId },
          txHash,
        });
    });
    return true;
  }

  async function openQuestion(question: BankQuestion) {
    const hot = wallet();
    const key = openKey(question.id);
    const existing = await hot.get(key);
    if (existing) {
      if (existing.status === 'pending') return 'blocked';
      return (await finishOpen(question, existing)) ? 'opened' : 'skipped';
    }
    const unix = (date: Date) => BigInt(Math.floor(date.getTime() / 1000));
    const start = unix(question.opensAt);
    if (start <= (await rpc.getBlock()).timestamp) {
      await failOpen(question, '未能在计划开盘前发送开市交易');
      return 'skipped';
    }
    const authKey = approvalKey(question.id);
    const existingApproval = await hot.get(authKey);
    if (existingApproval?.status === 'pending') return 'blocked';
    const balance = await rpc.readContract({
      ...token,
      functionName: 'balanceOf',
      args: [hot.address],
    });
    if (balance < question.maxSeedSpend) {
      await report({
        level: 'warning',
        type: 'market-open-insufficient-balance',
        subject: question.id,
        details: {
          wallet: hot.address,
          balance: balance.toString(),
          required: question.maxSeedSpend.toString(),
          message: '热钱包 USDC 余额低于种子支出上限',
        },
      });
      // 已发出的授权在开市流程结束前不能被下一题覆盖。
      return existingApproval?.status === 'confirmed' ? 'blocked' : 'skipped';
    }

    const approval =
      existingApproval ??
      (await hot.send(authKey, {
        to: collateral,
        data: encodeFunctionData({
          abi: erc20Abi,
          functionName: 'approve',
          args: [adaptor.address, question.maxSeedSpend],
        }),
      }));
    if (approval.status === 'pending') return 'blocked';
    if (approval.status === 'reverted') {
      await failOpen(
        question,
        '种子款授权交易执行失败',
        transactionHash(approval),
      );
      return 'skipped';
    }

    const allowance = await rpc.readContract({
      ...token,
      functionName: 'allowance',
      args: [hot.address, adaptor.address],
    });
    if (allowance !== question.maxSeedSpend) {
      await failOpen(question, '种子款授权与支出上限不一致');
      return 'skipped';
    }
    const args = [
      {
        timestampEnd: unix(question.closesAt),
        title: question.chainTitle,
        ancillaryData: '0x',
        imageUri: '',
        outcomeNames: question.outcomes.map(({ en }) => en),
        outcomeImageUris: question.outcomes.map(() => ''),
      },
      {
        timestampStart: unix(question.opensAt),
        parentTokenId: 0n,
        collateral,
        curve: addresses.curve,
      },
      question.otSeed,
    ] as const;
    try {
      await rpc.simulateContract({
        ...adaptor,
        account: hot.address,
        functionName: 'createMarket',
        args,
      });
    } catch (error) {
      if (
        error instanceof BaseError &&
        error.walk(
          (cause) => cause instanceof ContractFunctionRevertedError,
        ) instanceof ContractFunctionRevertedError
      ) {
        await failOpen(question, '开市模拟回退，请检查题目参数和种子支出上限');
        return 'skipped';
      }
      throw error;
    }
    if (start <= (await rpc.getBlock()).timestamp) {
      await failOpen(question, '种子款授权后已超过计划开盘时间');
      return 'skipped';
    }
    const record = await hot.send(key, {
      to: adaptor.address,
      data: encodeFunctionData({
        abi: adaptor.abi,
        functionName: 'createMarket',
        args,
      }),
    });
    if (record.status === 'pending') return 'blocked';
    return (await finishOpen(question, record)) ? 'opened' : 'skipped';
  }

  async function runOpenMarkets() {
    const hot = wallet();
    return hot.withWalletLock(async () => {
      await hot.resumePending();
      const { timestamp } = await rpc.getBlock();
      const date = (seconds: bigint) => new Date(Number(seconds) * 1000);
      // 优先恢复已有授权或开市记录，避免前一题的授权被另一题覆盖。
      const candidates = await db
        .select()
        .from(questionBank)
        .where(
          and(
            eq(questionBank.status, 'scheduled'),
            lte(
              questionBank.opensAt,
              date(timestamp + BigInt(openLeadSeconds)),
            ),
          ),
        )
        .orderBy(
          sql`exists (select 1 from ${pendingTx}
          where ${pendingTx.businessKey} in ('approve:open:' || ${questionBank.id}, 'open:' || ${questionBank.id})) desc`,
          questionBank.opensAt,
          questionBank.id,
        );
      let opened = 0;
      for (const question of candidates) {
        const result = await openQuestion(question);
        if (result === 'opened') opened++;
        if (result === 'blocked') break;
      }
      return opened;
    });
  }

  async function hasPendingDecision(questionId: Hash) {
    const [pending] = await db
      .select({ key: pendingTx.businessKey })
      .from(pendingTx)
      .where(
        and(
          eq(pendingTx.chainId, chainId),
          eq(pendingTx.status, 'pending'),
          or(
            eq(pendingTx.businessKey, `timeout:${questionId}`),
            sql`starts_with(${pendingTx.businessKey}, ${`resolve:${questionId}:`})`,
          ),
        ),
      )
      .limit(1);
    return !!pending;
  }

  function readResolutionAudits(questionId: Hash) {
    return db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.chainId, chainId),
          sql`${auditLog.action} in ('market.resolve', 'market.unresolve')`,
          sql`${auditLog.params}->>'questionId' = ${questionId}`,
        ),
      )
      .orderBy(auditLog.id);
  }

  async function runTimeoutSettlements() {
    const hot = wallet();
    return hot.withWalletLock(async () => {
      await hot.resumePending();
      const { timestamp } = await rpc.getBlock();
      const candidates = await db
        .select({ questionId: questions.questionId })
        .from(questions)
        .where(
          and(
            eq(questions.chainId, chainId),
            eq(questions.oracle, adaptor.address.toLowerCase() as Address),
            eq(questions.status, 'unresolved'),
            lte(questions.timestampEnd, timestamp - TIMEOUT_SECONDS),
          ),
        )
        .orderBy(questions.timestampEnd);
      let settled = 0;
      for (const { questionId } of candidates) {
        const key = `timeout:${questionId}`;
        const previous = await hot.get(key);
        if (
          previous?.status === 'confirmed' ||
          (await hasPendingDecision(questionId)) ||
          !canTimeout(await readState(questionId))
        )
          continue;
        if (previous?.status === 'reverted') {
          await report({
            level: 'warning',
            type: 'timeout-settlement-reverted',
            subject: questionId,
            details: {
              message: '此前超时结算回退，当前再次满足条件',
              txHash: transactionHash(previous),
            },
          });
          await hot.archiveReverted(
            key,
            `timeout-history:${questionId}:${previous.nonce}`,
          );
        }
        const record = await hot.send(key, {
          to: adaptor.address,
          data: encodeFunctionData({
            abi: adaptor.abi,
            functionName: 'settleTimeout',
            args: [questionId],
          }),
        });
        if (record.status === 'confirmed') settled++;
        if (record.status === 'reverted')
          await report({
            level: 'warning',
            type: 'timeout-settlement-reverted',
            subject: questionId,
            details: {
              message: '超时结算交易回退',
              txHash: transactionHash(record),
            },
          });
      }
      return settled;
    });
  }

  async function updateResolutionAudit(
    record: PendingTransaction,
    auditId: number,
  ) {
    const txHash = transactionHash(record);
    if (txHash)
      await db.transaction(async (tx) => {
        await wallet().verifyLease(tx);
        await tx
          .update(auditLog)
          .set({ txHash })
          .where(eq(auditLog.id, auditId));
      });
    return txHash;
  }

  async function reconcileResolutionAudits() {
    const hot = wallet();
    await hot.withWalletLock(() =>
      db.transaction(async (tx) => {
        await hot.verifyLease(tx);
        await tx.execute(sql`
        with hashes as (
          select distinct on (audit.id) audit.id, attempt.hash
          from ${auditLog} as audit
          join ${pendingTx} as pending on pending.business_key = audit.params->>'businessKey'
          join ${transactionAttempts} as attempt on attempt.business_key = pending.business_key
          where audit.chain_id = ${chainId} and audit.action in ('market.resolve', 'market.unresolve')
          order by audit.id,
            case when attempt.status in ('confirmed','reverted') then 0 else 1 end,
            attempt.position desc
        )
        update ${auditLog} as audit set tx_hash = hashes.hash
        from hashes where hashes.id = audit.id and audit.tx_hash is distinct from hashes.hash
      `);
      }),
    );
  }

  return {
    runOpenMarkets,
    runTimeoutSettlements,
    reconcileResolutionAudits,
    async previewResolution(input: ResolutionInput) {
      const [state, attempts] = await Promise.all([
        readState(input.questionId),
        readResolutionAudits(input.questionId),
      ]);
      assertResolutionAllowed(state, input);
      return describeResolution(input, state, attempts.length + 1);
    },
    async submitResolution(
      actor: Address,
      input: ResolutionInput,
      confirmation: ResolutionConfirmation,
    ) {
      const hot = wallet();
      return hot.withWalletLock(async () => {
        await hot.resumePending();
        const intent = serializableResolution(input);
        const action = `market.${input.action}`;
        const attempts = await readResolutionAudits(input.questionId);
        const previousIndex = attempts.findIndex(
          (row) => row.params.fingerprint === confirmation.fingerprint,
        );
        let audit = previousIndex === -1 ? undefined : attempts[previousIndex];
        let record = audit
          ? await hot.get(String(audit.params.businessKey))
          : undefined;
        if (
          audit &&
          (audit.action !== action ||
            audit.params.answer !==
              ('answer' in intent ? intent.answer : undefined) ||
            audit.params.evidenceUri !==
              ('evidenceUri' in intent ? intent.evidenceUri : undefined))
        ) {
          throw new OperationError(409, '提交参数与二次确认参数不一致');
        }

        if (!record) {
          const state = await readState(input.questionId);
          assertResolutionAllowed(state, input);
          const sequence =
            previousIndex === -1 ? attempts.length + 1 : previousIndex + 1;
          const preview = describeResolution(input, state, sequence);
          if (preview.confirmation.fingerprint !== confirmation.fingerprint)
            throw new OperationError(
              409,
              '确认参数或链上判定状态已变化，请重新预览',
            );
          if (await hasPendingDecision(input.questionId))
            throw new OperationError(409, '该题目已有待确认判定或超时结算');
          if (!audit) {
            const key = `resolve:${input.questionId}:${sequence}`;
            [audit] = await db.transaction(async (tx) => {
              await hot.verifyLease(tx);
              return tx
                .insert(auditLog)
                .values({
                  chainId,
                  actor,
                  action,
                  params: {
                    ...intent,
                    businessKey: key,
                    fingerprint: confirmation.fingerprint,
                    disputeWindowSeconds: preview.snapshot.disputeWindowSeconds,
                  },
                })
                .returning();
            });
          }
          const data =
            input.action === 'resolve'
              ? encodeFunctionData({
                  abi: adaptor.abi,
                  functionName: 'resolve',
                  args: [input.questionId, input.answer, input.evidenceUri],
                })
              : encodeFunctionData({
                  abi: adaptor.abi,
                  functionName: 'unresolve',
                  args: [input.questionId],
                });
          record = await hot.send(String(audit.params.businessKey), {
            to: adaptor.address,
            data,
          });
        }

        if (!audit) throw new Error('缺少判定审计记录');
        const txHash = await updateResolutionAudit(record, audit.id);
        const block =
          record.receipt && record.status === 'confirmed'
            ? await rpc.getBlock({ blockHash: record.receipt.blockHash })
            : undefined;
        return {
          status: record.status,
          txHash,
          resolvedAt:
            input.action === 'resolve'
              ? (block?.timestamp.toString() ?? null)
              : null,
          disputeWindowEndsAt: block
            ? (
                block.timestamp +
                BigInt(String(audit.params.disputeWindowSeconds))
              ).toString()
            : null,
        };
      });
    },
  };
}
