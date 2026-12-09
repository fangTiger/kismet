import {
  blitzDeployment,
  blitzDomain,
  blitzRoundTimes,
  kismetBlitzAbi,
  type BlitzDeployment,
} from 'kismet-sdk';
import type {
  PendingTransaction,
  TransactionSenderRequest,
} from 'kismet-sdk/server';
import { decodeFunctionData, toHex, type Address } from 'viem';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { blitzSettlementCursor } from '../db/schema';
import { createTestDb } from '../db/testing';
import type { BlitzRpc } from './chain';
import { runBlitzSettlement } from './settlement';
import type { SnapshotResult } from './snapshots';

vi.setConfig({ testTimeout: 30_000 });

const signer = blitzDeployment.config.initialSigner.toLowerCase() as Address;
const deployment: BlitzDeployment = blitzDeployment;
const { config } = deployment;
const blockNumber = 50n;
const evidenceHash = toHex(1n, { size: 32 });
const signature = toHex(9n, { size: 65 });
const roundTime = (id: bigint) => blitzRoundTimes(config, id);
const contract = deployment.addresses.blitz;
let database: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  database = await createTestDb();
}, 30_000);
afterAll(async () => {
  await database?.close();
});
beforeEach(async () => {
  await database.db.delete(blitzSettlementCursor);
});

function setup({
  head = roundTime(9n).close + 20n,
  rounds,
  voidAt,
  pendingAt,
  unavailableAt,
  quarantined = [],
  revert = false,
  wrongSigner = false,
}: {
  head?: bigint;
  rounds: Record<number, [number, Address?]>;
  voidAt?: bigint;
  pendingAt?: bigint;
  unavailableAt?: bigint;
  quarantined?: Address[];
  revert?: boolean;
  wrongSigner?: boolean;
}) {
  const { db } = database;
  function round(id: bigint) {
    const [status, account = signer] = rounds[Number(id)] ?? [0];
    return {
      status,
      total: status === 0 ? 0n : 10n,
      params: { signer: account },
    };
  }
  const getBlock = vi.fn(async () => ({
    number: blockNumber,
    timestamp: head,
  }));
  const multicall = vi.fn(
    async ({ contracts }: { contracts: { args: [bigint] }[] }) =>
      contracts.map(({ args }) => round(args[0])),
  );
  const readContract = vi.fn(
    async ({
      functionName,
      args,
    }: {
      functionName: string;
      args: [bigint | Address];
    }) =>
      functionName === 'quarantinedSigners'
        ? quarantined.includes(args[0] as Address)
        : round(BigInt(args[0])),
  );
  const rpc = { getBlock, multicall, readContract } as unknown as BlitzRpc;
  const records = new Map<string, PendingTransaction>();
  const send = vi.fn(async (key: string, request: TransactionSenderRequest) => {
    const call = decodeFunctionData({
      abi: kismetBlitzAbi,
      data: request.data!,
    });
    if (!revert) {
      if (call.functionName === 'settle') rounds[Number(call.args[0])] = [2];
      if (call.functionName === 'markRefund')
        rounds[Number(call.args[0])] = [3];
      if (call.functionName === 'voidSnapshot') {
        const edge = call.args[0].t;
        for (const id of Object.keys(rounds).map(Number)) {
          const { lock, close } = roundTime(BigInt(id));
          if (edge === lock || edge === close) rounds[id] = [3];
        }
      }
    }
    const record: PendingTransaction = {
      businessKey: key,
      chainId: deployment.chainId,
      from: signer,
      nonce: records.size,
      status: revert ? 'reverted' : 'confirmed',
      attempts: [],
    };
    records.set(key, record);
    return record;
  });
  const sender = {
    send,
    get: async (key: string) => records.get(key),
    archiveReverted: vi.fn(async (key: string) => {
      records.delete(key);
    }),
    resumePending: vi.fn(async () => {}),
  };
  const getOrCreateSnapshot = vi.fn(
    async (t: number): Promise<SnapshotResult> => {
      if (BigInt(t) === unavailableAt) return { status: 'unavailable' };
      if (BigInt(t) === pendingAt) return { status: 'pending', retryAfter: 10 };
      const common = {
        t,
        evidenceHash,
        evidence: '{}',
        domain: blitzDomain(deployment.chainId, contract),
        signatures: [
          { signer: wrongSigner ? toHex(2n, { size: 20 }) : signer, signature },
        ],
      };
      return {
        status: 'ready',
        bundle:
          BigInt(t) === voidAt
            ? { ...common, kind: 'void' }
            : { ...common, kind: 'snapshot', prices: ['100', '200', '300'] },
      };
    },
  );
  const report = vi.fn(async () => {});
  const run = (maxTransactions?: number, deadline = Date.now() + 20_000) =>
    runBlitzSettlement({
      db,
      rpc,
      deployment,
      sender,
      getOrCreateSnapshot,
      report,
      deadline,
      maxTransactions,
    });
  const calls = () =>
    send.mock.calls.map(([, request]) =>
      decodeFunctionData({ abi: kismetBlitzAbi, data: request.data! }),
    );
  return { run, calls, report, getOrCreateSnapshot, multicall };
}

async function cursor() {
  return (await database.db.select().from(blitzSettlementCursor))[0]?.nextRound;
}

it('跳过终态空轮，按链头窗口派送结算并保留待定轮之前的游标', async () => {
  const { run, calls, multicall, report } = setup({
    rounds: { 1: [2], 2: [3], 3: [1], 4: [1], 5: [1] },
    pendingAt: roundTime(3n).lock,
  });
  await run();
  expect(calls().map((call) => [call.functionName, call.args?.[0]])).toEqual([
    ['settle', 4n],
    ['settle', 5n],
  ]);
  expect(await cursor()).toBe(3n);
  expect(multicall).toHaveBeenCalledWith(
    expect.objectContaining({ blockNumber }),
  );
  expect(report).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'blitz-snapshot-pending' }),
  );
});

it('超时和隔离走退款，不读取对应签名包', async () => {
  const jailed = toHex(8n, { size: 20 });
  const { run, calls, getOrCreateSnapshot, report } = setup({
    head: roundTime(0n).close + BigInt(config.timeout),
    rounds: { 0: [1], 1: [1, jailed] },
    quarantined: [jailed],
  });
  await run();
  expect(calls().map((call) => [call.functionName, call.args?.[0]])).toEqual([
    ['markRefund', 0n],
    ['markRefund', 1n],
  ]);
  expect(getOrCreateSnapshot).not.toHaveBeenCalled();
  expect(report).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'blitz-signer-quarantined' }),
  );
});

it('同一签名者的共享作废边界仅提交一次', async () => {
  const { run, calls } = setup({
    rounds: { 0: [1], 1: [1] },
    voidAt: roundTime(0n).close,
  });
  await run();
  expect(calls().map((call) => call.functionName)).toEqual(['voidSnapshot']);
  expect(await cursor()).toBe(11n);
});

it('签名不匹配和回退都保留游标，回退发送可由后续调度重试', async () => {
  const mismatch = setup({ rounds: { 0: [1] }, wrongSigner: true });
  await mismatch.run();
  expect(mismatch.calls()).toEqual([]);
  expect(mismatch.report).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'blitz-signer-mismatch' }),
  );
  const reverted = setup({ rounds: { 0: [1] }, revert: true });
  await reverted.run();
  await reverted.run();
  expect(reverted.calls()).toHaveLength(2);
  expect(reverted.report).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'blitz-transaction-reverted' }),
  );
  expect(await cursor()).toBe(0n);
});

it('首次从超时回看窗口开始并限制发送笔数和截止时间', async () => {
  const { run, calls, multicall } = setup({
    head: roundTime(400n).close + 20n,
    rounds: { 0: [1], 40: [1], 41: [1], 42: [1] },
  });
  await run(2, Date.now() - 1);
  expect(multicall).not.toHaveBeenCalled();
  await run(2);
  expect(multicall.mock.calls[0][0].contracts[0].args[0]).toBe(40n);
  expect(calls().map((call) => call.args?.[0])).toEqual([40n, 41n]);
  expect(await cursor()).toBe(42n);
});

it('同一共享边界回滚后在本次调度只尝试一次', async () => {
  const { run, calls } = setup({
    rounds: { 0: [1], 1: [1] },
    voidAt: roundTime(0n).close,
    revert: true,
  });
  await run();
  expect(calls().map((call) => call.functionName)).toEqual(['voidSnapshot']);
  expect(await cursor()).toBe(0n);
});

it('一侧有效的 Void 可直接处理另一侧签名服务不可用的轮', async () => {
  const { run, calls } = setup({
    rounds: { 0: [1] },
    voidAt: roundTime(0n).lock,
    unavailableAt: roundTime(0n).close,
  });
  await run();
  expect(calls().map((call) => call.functionName)).toEqual(['voidSnapshot']);
});
