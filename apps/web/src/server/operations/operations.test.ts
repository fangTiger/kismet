import { eq } from 'drizzle-orm';
import { beforeAll, afterAll, expect, it, vi } from 'vitest';
import { getAddress, keccak256, stringToHex, type Hash } from 'viem';
import type { PendingTransaction } from 'kismet-sdk/server';
import { TransactionNonceReservedError } from 'kismet-sdk/server';
import { createTestDb } from '../db/testing';
import { auditLog, pendingTx, scheduleStatus } from '../db/schema';
import * as databaseClient from '../db/client';
import { GET as getStatus } from '../../app/api/status/route';
import { createDbTransactionSenderPersistence } from '../db/transaction-sender';
import { createQuestionBank, questionInputSchema } from './questions';
import { createOperationsSender } from './sender';
import {
  assertResolutionAllowed,
  createMarketOperations,
  canTimeout,
  type ResolutionState,
} from './markets';
import { readScheduleStatus } from './schedule-status';

let fixture: Awaited<ReturnType<typeof createTestDb>>;
const actor = getAddress('0x0000000000000000000000000000000000000011');
const chainId = 31337;
const now = new Date('2026-12-07T00:00:00Z');
const state: ResolutionState = {
  timestamp: 1_000_000n,
  end: 100n,
  outcomes: 2n,
  answer: 1n,
  resolvedAt: 900_000n,
  lastUnresolvedAt: 0n,
  correctionCount: 0n,
  disputeWindow: 86_400n,
  finalised: false,
};
const id = keccak256(stringToHex('示例'));
const question = {
  chainTitle: '示例',
  title: { zh: '展示', en: 'Display' },
  outcomes: [
    { zh: '是', en: 'Yes' },
    { zh: '否', en: 'No' },
  ],
  category: 'test',
  opensAt: '2026-12-08T00:00:00Z',
  closesAt: '2026-12-09T00:00:00Z',
  evidenceRequirements: '公开来源',
  otSeed: '20',
  maxSeedSpend: '100',
  status: 'scheduled',
};

beforeAll(async () => {
  fixture = await createTestDb();
});
afterAll(async () => {
  await fixture?.close();
});

it('题库检查题名哈希、种子 tick 和数据库唯一性并写审计', async () => {
  const titleUsed = vi.fn(
    async (hash: Hash) => hash === keccak256(stringToHex('已用')),
  );
  const bank = createQuestionBank({
    db: fixture.db,
    chainId,
    tick: async () => 10n,
    titleUsed,
    now: () => now,
  });
  const input = questionInputSchema.parse(question);
  const saved = await bank.saveQuestion(actor, input);
  expect(titleUsed).toHaveBeenCalledWith(id);
  expect(saved.status).toBe('scheduled');
  await expect(bank.saveQuestion(actor, input)).rejects.toMatchObject({
    status: 409,
  });
  await expect(
    bank.saveQuestion(actor, { ...input, chainTitle: '已用' }),
  ).rejects.toMatchObject({ status: 409 });
  await expect(
    bank.saveQuestion(actor, { ...input, otSeed: 21n }),
  ).rejects.toMatchObject({ status: 400 });
  await bank.deleteQuestion(actor, saved.id);
  expect(await bank.listQuestions()).toEqual([]);
  expect(await fixture.db.select().from(auditLog)).toMatchObject([
    { actor, action: 'question.create' },
    { actor, action: 'question.delete' },
  ]);
});

it('题库拒绝超过合约字节上限的链上标题或结果名，及重复链上结果名', () => {
  expect(
    questionInputSchema.safeParse({ ...question, chainTitle: '题'.repeat(334) })
      .success,
  ).toBe(false);
  expect(
    questionInputSchema.safeParse({
      ...question,
      outcomes: [{ zh: '是', en: 'é'.repeat(26) }, question.outcomes[1]],
    }).success,
  ).toBe(false);
  expect(
    questionInputSchema.safeParse({
      ...question,
      outcomes: [question.outcomes[0], question.outcomes[0]],
    }).success,
  ).toBe(false);
});

it('判定拒绝多位答案和未截止，改判耗尽时禁止撤销', () => {
  const resolve = {
    action: 'resolve',
    questionId: id,
    answer: 2n,
    evidenceUri: 'ipfs://proof',
  } as const;
  expect(() => assertResolutionAllowed(state, resolve)).not.toThrow();
  expect(() =>
    assertResolutionAllowed(state, { ...resolve, answer: state.answer }),
  ).toThrow();
  expect(() =>
    assertResolutionAllowed(state, { ...resolve, answer: 3n }),
  ).toThrow();
  expect(() =>
    assertResolutionAllowed({ ...state, timestamp: state.end - 1n }, resolve),
  ).toThrow();
  const exhausted = { ...state, correctionCount: 3n };
  expect(() => assertResolutionAllowed(exhausted, resolve)).toThrow();
  expect(() =>
    assertResolutionAllowed(exhausted, { action: 'unresolve', questionId: id }),
  ).toThrow();
});

it('超时结算同时满足七天、未判定和最后一次撤销窗口', () => {
  const unresolved = { ...state, answer: 0n };
  expect(canTimeout(unresolved)).toBe(true);
  expect(canTimeout(state)).toBe(false);
  expect(
    canTimeout({ ...unresolved, timestamp: state.end + 7n * 86_400n - 1n }),
  ).toBe(false);
  expect(
    canTimeout({
      ...unresolved,
      lastUnresolvedAt: state.timestamp - state.disputeWindow + 1n,
    }),
  ).toBe(false);
});

it('并发流程在同一发送地址串行，每笔新发送前恢复全部未终结记录并告警 nonce 占用', async () => {
  const { db } = fixture;
  await db.insert(pendingTx).values([
    {
      businessKey: 'existing:1',
      chainId,
      from: actor,
      nonce: 0n,
      status: 'pending',
    },
    {
      businessKey: 'existing:2',
      chainId,
      from: actor,
      nonce: 1n,
      status: 'pending',
    },
  ]);
  const events: string[] = [];
  const report = vi.fn(async () => {});
  const sender = createOperationsSender(
    db,
    chainId,
    {
      ...createDbTransactionSenderPersistence(db, chainId),
      sender: {
        address: actor,
        waitForReceipt: async () => undefined,
        resume: async (key) => {
          events.push(key);
          return undefined;
        },
        send: async (key) => {
          events.push(key);
          if (key === 'blocked')
            throw new TransactionNonceReservedError('existing:2', actor, 1);
          return { businessKey: key } as PendingTransaction;
        },
      },
    },
    report,
  );
  const first = sender.withWalletLock(async () => {
    await sender.send('first', { to: actor });
    await sender.send('second', { to: actor });
  });
  const second = sender.withWalletLock(() =>
    sender.send('blocked', { to: actor }),
  );
  const result = await Promise.allSettled([first, second]);
  expect(result[1].status).toBe('rejected');
  expect(events).toEqual([
    'existing:1',
    'existing:2',
    'first',
    'existing:1',
    'existing:2',
    'second',
    'existing:1',
    'existing:2',
    'blocked',
  ]);
  expect(report).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'transaction-nonce-reserved',
      subject: actor,
    }),
  );
});

it('状态接口单独公开最近一次调度成功时间，首次调度前为 null', async () => {
  expect(await readScheduleStatus(fixture.db, chainId)).toMatchObject({
    lastSuccessfulScheduleAt: null,
  });
});

it('状态 Route Handler 返回调度成功时间与公共缓存策略', async () => {
  const date = new Date('2026-12-07T10:30:00.000Z');
  await fixture.db
    .insert(scheduleStatus)
    .values({ chainId: 5042002, lastSuccessAt: date });
  const useDatabase = vi
    .spyOn(databaseClient, 'withDb')
    .mockImplementation((fn) => fn(fixture.db));
  try {
    const response = await getStatus(
      new Request('https://test.example/api/status'),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe(
      'public, s-maxage=30, stale-while-revalidate=30',
    );
    expect(await response.json()).toMatchObject({
      lastSuccessfulScheduleAt: date.toISOString(),
      lastSuccessfulIndexAt: null,
    });
  } finally {
    useDatabase.mockRestore();
  }
});

it('判定交易回退后可重新预览发送，同时回放旧确认返回原交易', async () => {
  const questionId = keccak256(stringToHex('重新判定'));
  const args = {
    action: 'resolve',
    questionId,
    answer: 1n,
    evidenceUri: 'ipfs://proof',
  } as const;
  const records = new Map<string, PendingTransaction>();
  const sender = {
    address: actor,
    withWalletLock: <T>(task: () => Promise<T>) => task(),
    resumePending: async () => {},
    verifyLease: async () => {},
    archiveReverted: async () => {},
    waitForReceipt: async () => undefined,
    get: async (key: string) => records.get(key),
    send: vi.fn(async (key: string) => {
      const record = {
        businessKey: key,
        chainId,
        from: actor,
        nonce: records.size,
        status: 'reverted',
        attempts: [],
      } as const;
      records.set(key, record);
      return record;
    }),
  };
  const rpc = {
    getBlock: async () => ({ number: 1n, timestamp: 1_000_000n }),
    readContract: async ({ functionName }: { functionName: string }) =>
      ({
        getOutcomeEnd: 1n,
        getNumOutcomes: 2n,
        isFinalised: false,
        DISPUTE_WINDOW: 60n,
      })[functionName] ?? 0n,
  } as unknown as Parameters<typeof createMarketOperations>[0]['rpc'];
  const ops = createMarketOperations({
    db: fixture.db,
    rpc,
    chainId,
    sender,
    collateral: actor,
    addresses: { adaptor: actor, controller: actor, curve: actor },
    report: async () => {},
  });
  const first = await ops.previewResolution(args);
  expect(
    (await ops.submitResolution(actor, args, first.confirmation)).status,
  ).toBe('reverted');
  const second = await ops.previewResolution(args);
  expect(second.confirmation).not.toEqual(first.confirmation);
  const timeoutKey = `timeout:${questionId}`;
  await fixture.db.insert(pendingTx).values({
    businessKey: timeoutKey,
    chainId,
    from: actor,
    nonce: 8n,
    status: 'pending',
  });
  await expect(
    ops.submitResolution(actor, args, second.confirmation),
  ).rejects.toMatchObject({ status: 409 });
  await fixture.db
    .delete(pendingTx)
    .where(eq(pendingTx.businessKey, timeoutKey));

  await ops.submitResolution(actor, args, second.confirmation);
  await ops.submitResolution(actor, args, first.confirmation);
  expect(sender.send.mock.calls.map(([key]) => key)).toEqual([
    `resolve:${questionId}:1`,
    `resolve:${questionId}:2`,
  ]);
});

it('超时交易回退后可释放业务键并保留原 nonce 和完整替换链', async () => {
  const { db } = fixture;
  const persistence = createDbTransactionSenderPersistence(db, chainId);
  const questionId = keccak256(stringToHex('超时结算归档'));
  const key = `timeout:${questionId}`;
  const archivalKey = `timeout-history:${questionId}:9`;
  const firstHash = keccak256(stringToHex('原交易'));
  const secondHash = keccak256(stringToHex('替换交易'));
  const attempt = {
    rawTransaction: '0x01',
    signedAt: 1,
    maxFeePerGas: 10n,
    maxPriorityFeePerGas: 1n,
  } as const;
  const record: PendingTransaction = {
    businessKey: key,
    chainId,
    from: actor,
    nonce: 9,
    status: 'reverted',
    attempts: [
      { ...attempt, hash: firstHash, status: 'reverted' },
      { ...attempt, hash: secondHash, status: 'replaced', replaces: firstHash },
    ],
  };
  await persistence.store.insert(record);
  const sender = createOperationsSender(
    db,
    chainId,
    {
      ...persistence,
      sender: {
        address: actor,
        waitForReceipt: async () => undefined,
        resume: async () => undefined,
        send: async () => {
          throw new Error('本测试不广播');
        },
      },
    },
    async () => {},
  );
  await sender.archiveReverted(key, archivalKey);
  expect(await sender.get(key)).toBeUndefined();
  expect(await persistence.store.findByNonce(actor, 9)).toEqual({
    ...record,
    businessKey: archivalKey,
  });
});
