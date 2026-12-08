import { setTimeout as delay } from 'node:timers/promises';
import { and, desc, eq, inArray, lte, or, sql } from 'drizzle-orm';
import {
  maxResolutionCorrections,
  resolutionConfirmationSchema,
  resolutionInputSchema,
} from 'kismet-api';
import { ftControllerV2Abi, kismetAdaptorAbi } from 'kismet-sdk';
import {
  logServerError,
  TransactionRpcError,
  type PendingTransaction,
} from 'kismet-sdk/server';
import {
  BaseError,
  ContractFunctionRevertedError,
  encodeFunctionData,
  erc20Abi,
  isAddressEqual,
  keccak256,
  parseEventLogs,
  stringToHex,
  type Address,
  type Hash,
  type PublicClient,
} from 'viem';
import type { z } from 'zod';
import type { Database } from '../db/client';
import { createDbTransactionSenderPersistence } from '../db/transaction-sender';
import {
  auditLog,
  markets,
  outcomes,
  pendingTx,
  questionBank,
  questions,
  resolutions,
  transactionAttempts,
} from '../db/schema';
import { OperationError } from './errors';
import { approvalKey, openKey, type BankQuestion } from './questions';
import type { OperationsSender, ReportAlert } from './sender';

const TIMEOUT_SECONDS = 7n * 86_400n;
const MAX_CORRECTIONS = BigInt(maxResolutionCorrections);
const MAX_RESOLUTION_RECEIPT_WAIT_MS = 8_000;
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
  resolutionReceiptWaitMs = MAX_RESOLUTION_RECEIPT_WAIT_MS,
}: {
  db: Database;
  rpc: Pick<PublicClient, 'getBlock' | 'readContract' | 'simulateContract'> &
    Partial<Pick<PublicClient, 'getTransactionReceipt'>>;
  chainId: number;
  addresses: { adaptor: Address; controller: Address; curve: Address };
  collateral: Address;
  sender?: OperationsSender;
  report: ReportAlert;
  openLeadSeconds?: number;
  resolutionReceiptWaitMs?: number;
}) {
  if (!Number.isSafeInteger(openLeadSeconds) || openLeadSeconds <= 0)
    throw new RangeError('开市提前量必须为正整数秒');
  if (
    !Number.isSafeInteger(resolutionReceiptWaitMs) ||
    resolutionReceiptWaitMs < 0 ||
    resolutionReceiptWaitMs > MAX_RESOLUTION_RECEIPT_WAIT_MS
  )
    throw new RangeError('判定回执等待时限须为 0 至 8000 毫秒');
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

  async function readState(
    questionId: Hash,
    atBlock?: { number: bigint; timestamp: bigint },
    window?: bigint,
  ): Promise<ResolutionState> {
    const block = atBlock ?? await rpc.getBlock();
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
      window ?? rpc.readContract({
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
    if (record.status !== 'confirmed') {
      const message =
        record.status === 'superseded_external'
          ? '开市交易 nonce 被库外交易占用，请人工核查'
          : '开市交易执行失败';
      await failOpen(question, message, txHash);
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
    const balance =
      existingApproval?.status === 'superseded_external'
        ? undefined
        : await rpc.readContract({
            ...token,
            functionName: 'balanceOf',
            args: [hot.address],
          });
    if (balance !== undefined && balance < question.maxSeedSpend) {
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
    if (approval.status !== 'confirmed') {
      await failOpen(
        question,
        approval.status === 'superseded_external'
          ? '种子款授权交易 nonce 被库外交易占用，请人工核查'
          : '种子款授权交易执行失败',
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
        imageUri: question.imageUri,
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
          previous?.status === 'superseded_external' ||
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

  async function readResolutionReceiptFields(
    record: PendingTransaction,
    audit: typeof auditLog.$inferSelect,
    deadline: number,
  ) {
    if (!record.receipt || record.status !== 'confirmed') return undefined;
    const { resolvedAt, lastUnresolvedAt, disputeWindowEndsAt } = audit.params;
    if (typeof disputeWindowEndsAt === 'string') {
      return {
        resolvedAt: typeof resolvedAt === 'string' ? resolvedAt : null,
        lastUnresolvedAt:
          typeof lastUnresolvedAt === 'string' ? lastUnresolvedAt : null,
        disputeWindowEndsAt,
      };
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) return undefined;
    const timer = new AbortController();
    try {
      const block = await Promise.race([
        rpc
          .getBlock({ blockHash: record.receipt.blockHash })
          .catch((error: unknown) => {
            logServerError(
              'market-operations',
              'read-resolution-block',
              error,
              { level: 'warn' },
            );
            return undefined;
          }),
        delay(remaining, undefined, { signal: timer.signal }),
      ]);
      if (!block) return undefined;
      const timestamp = block.timestamp.toString();
      return {
        resolvedAt: audit.action === 'market.resolve' ? timestamp : null,
        lastUnresolvedAt:
          audit.action === 'market.unresolve' ? timestamp : null,
        disputeWindowEndsAt: (
          block.timestamp + BigInt(String(audit.params.disputeWindowSeconds))
        ).toString(),
      };
    } finally {
      timer.abort();
    }
  }

  function resolutionResult(
    record: PendingTransaction,
    fields: Awaited<ReturnType<typeof readResolutionReceiptFields>>,
  ) {
    return {
      status: record.status === 'confirmed' && !fields ? ('pending' as const) : record.status,
      txHash: transactionHash(record),
      resolvedAt: fields?.resolvedAt ?? null,
      disputeWindowEndsAt: fields?.disputeWindowEndsAt ?? null,
    };
  }

  async function getResolutionStatus(questionId: Hash, fingerprint: Hash) {
    const [audit] = await db.select().from(auditLog).where(and(
      eq(auditLog.chainId, chainId),
      inArray(auditLog.action, ['market.resolve', 'market.unresolve']),
      sql`${auditLog.params}->>'questionId' = ${questionId}`,
      sql`${auditLog.params}->>'fingerprint' = ${fingerprint}`,
    )).limit(1);
    if (!audit) throw new OperationError(404, '未找到此判定记录');
    const { store } = createDbTransactionSenderPersistence(db, chainId);
    let record = await store.findByBusinessKey(String(audit.params.businessKey));
    if (!record)
      return { status: 'pending' as const, txHash: audit.txHash, resolvedAt: null, disputeWindowEndsAt: null };

    if (record.status === 'pending' && rpc.getTransactionReceipt) {
      // 查询回执不广播、不替换交易，也不写入运营发送器状态。
      const attempts = [...record.attempts].reverse();
      for (const { hash } of attempts) {
        const receipt = await rpc.getTransactionReceipt({ hash }).catch(() => undefined);
        if (!receipt) continue;
        record = { ...record, receipt, status: receipt.status === 'success' ? 'confirmed' : 'reverted' };
        break;
      }
    }
    const fields = await readResolutionReceiptFields(record, audit, Date.now() + MAX_RESOLUTION_RECEIPT_WAIT_MS);
    return resolutionResult(record, fields);
  }

  async function listResolutions() {
    const block = await rpc.getBlock();
    const candidates = await db.select({
      id: questions.questionId,
      market: markets.market,
      title: questions.title,
      localizedTitle: questionBank.title,
      localizedOutcomes: questionBank.outcomes,
    }).from(questions).innerJoin(markets, and(
      eq(markets.chainId, questions.chainId),
      eq(markets.questionId, questions.questionId),
    )).leftJoin(questionBank, eq(questionBank.market, markets.market)).where(and(
      eq(questions.chainId, chainId),
      eq(questions.oracle, adaptor.address.toLowerCase() as Address),
      inArray(questions.status, ['unresolved', 'resolved']),
      lte(questions.timestampEnd, block.timestamp),
    )).orderBy(questions.timestampEnd, markets.market);
    if (!candidates.length) return [];

    const ids = [...new Set(candidates.map(({ id }) => id))];
    const [names, evidenceRows, window] = await Promise.all([
      db.select().from(outcomes).where(and(
        eq(outcomes.chainId, chainId), inArray(outcomes.questionId, ids),
      )).orderBy(outcomes.tokenId),
      db.selectDistinctOn([resolutions.questionId, resolutions.answer], {
        id: resolutions.questionId, answer: resolutions.answer, uri: resolutions.evidenceUri,
      }).from(resolutions).where(and(
        eq(resolutions.chainId, chainId), inArray(resolutions.questionId, ids),
        inArray(resolutions.kind, ['resolve', 'emergency']),
      )).orderBy(resolutions.questionId, resolutions.answer,
        desc(resolutions.blockNumber), desc(resolutions.transactionIndex), desc(resolutions.logIndex)),
      rpc.readContract({ ...adaptor, blockNumber: block.number, functionName: 'DISPUTE_WINDOW' }),
    ]);

    const namesByQuestion = new Map<Hash, typeof names>();
    for (const name of names) {
      const existing = namesByQuestion.get(name.questionId) ?? [];
      existing.push(name);
      namesByQuestion.set(name.questionId, existing);
    }
    const evidence = new Map(evidenceRows.map(({ id, answer, uri }) => [`${id}:${answer}`, uri]));
    const states = new Map<Hash, ResolutionState>();
    for (let index = 0; index < ids.length; index += 6) {
      await Promise.all(ids.slice(index, index + 6).map(async (id) => {
        states.set(id, await readState(id, block, window));
      }));
    }

    return candidates.flatMap(({ id, market, title, localizedTitle, localizedOutcomes }) => {
      const state = states.get(id)!;
      if (state.finalised || state.timestamp < state.end) return [];
      const endsAt = state.answer === 0n ? null : state.resolvedAt + state.disputeWindow;
      const status = endsAt === null ? 'awaiting_resolution' as const
        : state.timestamp < endsAt ? 'dispute' as const : 'awaiting_finalisation' as const;
      return [{
        questionId: id,
        market,
        title: localizedTitle ?? { zh: title, en: title },
        outcomes: (namesByQuestion.get(id) ?? []).map(({ tokenId, name }, index) => ({
          answer: tokenId.toString(),
          name: localizedOutcomes?.[index] ?? { zh: name, en: name },
        })),
        status,
        currentAnswer: state.answer.toString(),
        correctionsUsed: Number(state.correctionCount),
        disputeWindowEndsAt: endsAt?.toString() ?? null,
        evidenceUri: evidence.get(`${id}:${state.answer}`) ?? null,
      }];
    });
  }

  async function updateResolutionAudit(
    record: PendingTransaction,
    audit: typeof auditLog.$inferSelect,
    deadline: number,
  ) {
    const txHash = transactionHash(record);
    // 运营派生字段写入审计，市场投影仍由索引器按区块顺序更新。
    const fields = await readResolutionReceiptFields(record, audit, deadline);
    if (
      txHash !== audit.txHash ||
      (fields && typeof audit.params.disputeWindowEndsAt !== 'string')
    ) {
      await db.transaction(async (tx) => {
        await wallet().verifyLease(tx);
        await tx
          .update(auditLog)
          .set({
            txHash,
            ...(fields
              ? {
                  params: {
                    ...audit.params,
                    ...fields,
                    receiptBlockNumber: record.receipt?.blockNumber.toString(),
                  },
                }
              : {}),
          })
          .where(eq(auditLog.id, audit.id));
      });
    }
    return resolutionResult(record, fields);
  }

  async function reconcileResolutionAudits() {
    const hot = wallet();
    await hot.withWalletLock(async () => {
      await db.transaction(async (tx) => {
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
      });
      const missing = await db
        .select({ audit: auditLog, key: pendingTx.businessKey })
        .from(auditLog)
        .innerJoin(
          pendingTx,
          sql`${pendingTx.businessKey} = ${auditLog.params}->>'businessKey'`,
        )
        .where(
          and(
            eq(auditLog.chainId, chainId),
            eq(pendingTx.chainId, chainId),
            eq(pendingTx.status, 'confirmed'),
            sql`${auditLog.action} in ('market.resolve', 'market.unresolve')`,
            sql`${auditLog.params}->>'disputeWindowEndsAt' is null`,
          ),
        );
      const deadline = Date.now() + MAX_RESOLUTION_RECEIPT_WAIT_MS;
      for (const { audit, key } of missing) {
        if (Date.now() >= deadline) break;
        const record = await hot.get(key);
        if (record) await updateResolutionAudit(record, audit, deadline);
      }
    });
  }

  return {
    listResolutions,
    getResolutionStatus,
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
          record = await hot.send(
            String(audit.params.businessKey),
            {
              to: adaptor.address,
              data,
            },
            { deferReceipt: true },
          );
        }

        if (!audit) throw new Error('缺少判定审计记录');
        const deadline = Date.now() + resolutionReceiptWaitMs;
        if (record.status === 'pending' && resolutionReceiptWaitMs > 0) {
          try {
            record =
              (await hot.waitForReceipt(
                record.businessKey,
                Math.max(0, deadline - Date.now()),
              )) ?? record;
          } catch (error) {
            // 广播已获接受时，回执读取异常也留待调度恢复。
            if (!(error instanceof TransactionRpcError)) throw error;
          }
        }
        return updateResolutionAudit(record, audit, deadline);
      });
    },
  };
}
