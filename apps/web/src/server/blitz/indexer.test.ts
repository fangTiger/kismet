import { blitzDeployment, blitzRoundTimes, kismetBlitzAbi } from 'kismet-sdk';
import {
  encodeAbiParameters,
  encodeEventTopics,
  toHex,
  zeroAddress,
  type Address,
  type Hash,
  type Hex,
  type Log,
} from 'viem';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import * as locks from '../db/locks';
import { acquireLease, releaseLease } from '../db/locks';
import {
  blitzEvents,
  blitzIndexCheckpoints,
  blitzIndexCursor,
  blitzPositions,
  blitzRounds,
  jobLock,
} from '../db/schema';
import { createTestDb } from '../db/testing';
import { reconcileBlitz } from '../monitoring/blitz';
import type { BlitzRpc } from './chain';
import { createBlitzIndexer } from './indexer';

vi.setConfig({ testTimeout: 30_000 });

const deployment = { ...blitzDeployment, startBlock: 1 };
const blitz = deployment.addresses.blitz.toLowerCase() as Address;
const alice = toHex(11, { size: 20 });
const bob = toHex(12, { size: 20 });
const carol = toHex(13, { size: 20 });
const hash = (value: bigint | number) => toHex(value, { size: 32 });
const timestamp = (block: bigint) => BigInt(deployment.config.genesis) + block;
const evidenceHash = hash(999);

type MinedLog = Log<bigint, number, false>;
function event(
  block: number,
  logIndex: number,
  name: string,
  args: Record<string, bigint | number | Address | Hash | boolean | bigint[]>,
  overrides: Partial<MinedLog> = {},
): MinedLog {
  const abi = kismetBlitzAbi.find(
    (item) => item.type === 'event' && item.name === name,
  );
  if (!abi || abi.type !== 'event') throw new Error('未找到事件 ABI');
  const inputs = abi.inputs.filter(
    (input) => !('indexed' in input && input.indexed),
  );
  return {
    address: blitz,
    blockHash: hash(block),
    blockNumber: BigInt(block),
    transactionHash: hash(block + 100),
    transactionIndex: 0,
    logIndex,
    topics: encodeEventTopics({ abi: [abi], args }) as [Hex, ...Hex[]],
    data: encodeAbiParameters(
      inputs,
      inputs.map(({ name }) => args[name!]),
    ),
    removed: false,
    ...overrides,
  };
}

function bet(
  block: number,
  index: number,
  roundId: bigint,
  user: Address,
  outcome: number,
  amount: bigint,
) {
  return event(block, index, 'BetPlaced', { roundId, user, outcome, amount });
}

function settle(block: number, roundId: bigint, total: bigint, fee: bigint) {
  return event(block, 0, 'RoundSettled', {
    roundId,
    total,
    fee,
    winnerMask: 1,
    startPrices: [1n, 2n, 3n],
    endPrices: [2n, 2n, 3n],
    evidenceHashStart: evidenceHash,
    evidenceHashEnd: hash(1000),
  });
}

function fixture(head: bigint, logs: MinedLog[]) {
  const canonical = new Map<bigint, Hash>();
  const values: Record<string, bigint> = {};
  const chain = {
    getBlock: vi.fn(
      async ({ blockNumber = head }: { blockNumber?: bigint } = {}) => {
        if (blockNumber > head) throw new Error('区块不存在');
        return {
          number: blockNumber,
          timestamp: timestamp(blockNumber),
          hash: canonical.get(blockNumber) ?? hash(blockNumber),
        };
      },
    ),
    getLogs: vi.fn(
      async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) =>
        logs.filter(
          ({ blockNumber }) =>
            fromBlock <= blockNumber && blockNumber <= toBlock,
        ),
    ),
    readContract: vi.fn(
      async ({ functionName }: { functionName: string }) =>
        values[functionName],
    ),
  };
  return { canonical, chain, values, rpc: chain as unknown as BlitzRpc };
}

let database: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  database = await createTestDb();
}, 30_000);
afterAll(async () => await database?.close());
beforeEach(async () => {
  for (const table of [
    blitzPositions,
    blitzRounds,
    blitzEvents,
    blitzIndexCursor,
    blitzIndexCheckpoints,
    jobLock,
  ]) {
    await database.db.delete(table);
  }
});

it('从部署区块按日志顺序投影，记录治理事件并幂等去重', async () => {
  const rotation = event(1, 0, 'SignerRotated', {
    previousSigner: zeroAddress,
    newSigner: alice,
    effectiveRound: 0n,
  });
  const place = bet(2, 0, 0n, alice, 0, 10n);
  const { rpc, chain } = fixture(4n, [
    event(4, 1, 'Claimed', {
      roundId: 0n,
      user: alice,
      amount: 10n,
      isRefund: true,
    }),
    event(4, 0, 'RoundVoided', { roundId: 0n, reason: 3, evidenceHash }),
    settle(3, 0n, 30n, 2n),
    bet(2, 1, 0n, bob, 1, 20n),
    place,
    place,
    rotation,
    { ...rotation, address: carol },
  ]);
  const { db } = database;
  const indexer = createBlitzIndexer({ db, rpc, deployment, segmentSize: 3 });
  expect(await indexer.advance(4n)).toBe(4n);
  expect(await indexer.advance(4n)).toBe(4n);
  expect(chain.getLogs.mock.calls.map(([range]) => range)).toEqual([
    { address: blitz, fromBlock: 1n, toBlock: 3n },
    { address: blitz, fromBlock: 4n, toBlock: 4n },
  ]);
  expect(await db.select().from(blitzEvents)).toHaveLength(6);
  expect(await db.select().from(blitzEvents)).toContainEqual(
    expect.objectContaining({
      eventName: 'SignerRotated',
      args: {
        previousSigner: zeroAddress,
        newSigner: alice,
        effectiveRound: '0',
      },
    }),
  );
  expect(await db.select().from(blitzRounds)).toMatchObject([
    {
      roundId: 0n,
      close: blitzRoundTimes(deployment.config, 0n).close,
      status: 'refundable',
      stake0: 10n,
      stake1: 20n,
      stake2: 0n,
      total: 30n,
      winnerMask: 0,
      fee: 0n,
      payoutPool: 30n,
      settledAt: timestamp(3n),
      voidedAt: timestamp(4n),
      voidReason: 3,
      voidEvidenceHash: evidenceHash,
      claimStarted: true,
      paid: 10n,
    },
  ]);
  expect(await db.select().from(blitzPositions)).toContainEqual(
    expect.objectContaining({
      user: alice,
      stake0: 10n,
      claimed: true,
      claimedAmount: 10n,
      isRefund: true,
    }),
  );
});

it('重组撤销孤块作废和领取并以新链重放，超时或租约失效不推进游标', async () => {
  const logs = [
    bet(1, 0, 0n, alice, 0, 10n),
    bet(1, 1, 0n, bob, 1, 20n),
    settle(2, 0n, 30n, 2n),
    event(3, 0, 'RoundVoided', { roundId: 0n, reason: 3, evidenceHash }),
    event(3, 1, 'Claimed', {
      roundId: 0n,
      user: bob,
      amount: 20n,
      isRefund: true,
    }),
  ];
  const { rpc, canonical, chain } = fixture(4n, logs);
  const { db } = database;
  const indexer = createBlitzIndexer({ db, rpc, deployment, segmentSize: 2 });
  expect(await indexer.advance(4n, { deadline: Date.now() - 1 })).toBe(0n);
  expect(chain.getLogs).not.toHaveBeenCalled();
  await indexer.advance(4n, { canContinue: async () => false });
  expect(await indexer.getCursor()).toBeUndefined();
  await indexer.advance(4n);
  for (const number of [3n, 4n]) canonical.set(number, hash(number + 300n));
  logs.splice(
    3,
    2,
    event(
      3,
      0,
      'FeesReleased',
      { roundId: 0n, protocol: 1n, integrator: 1n, isDust: false },
      { blockHash: hash(303) },
    ),
    event(
      3,
      1,
      'Claimed',
      { roundId: 0n, user: alice, amount: 28n, isRefund: false },
      { blockHash: hash(303) },
    ),
  );
  await indexer.advance(4n);
  expect(await indexer.getCursor()).toMatchObject({
    blockNumber: 4n,
    blockHash: hash(304),
  });
  expect(await db.select().from(blitzRounds)).toMatchObject([
    {
      status: 'settled',
      winnerMask: 1,
      fee: 2n,
      payoutPool: 28n,
      voidedAt: null,
      voidReason: null,
      claimStarted: true,
      paid: 28n,
      startPrices: ['1', '2', '3'],
      endPrices: ['2', '2', '3'],
      evidenceHashStart: evidenceHash,
      evidenceHashEnd: hash(1000),
    },
  ]);
  expect(await db.select().from(blitzPositions)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        user: alice,
        claimed: true,
        claimedAmount: 28n,
        isRefund: false,
      }),
      expect.objectContaining({
        user: bob,
        claimed: false,
        claimedAmount: null,
        isRefund: null,
      }),
    ]),
  );
  expect(
    (await db.select().from(blitzEvents)).map(({ eventName }) => eventName),
  ).not.toContain('RoundVoided');
});

it('按同一区块核对五项链上账面和余额，差异时产生告警', async () => {
  const logs = [
    bet(2, 0, 0n, alice, 0, 2n),
    bet(2, 1, 0n, bob, 0, 1n),
    bet(2, 2, 0n, carol, 1, 62n),
    settle(3, 0n, 65n, 1n),
    event(4, 0, 'FeesReleased', {
      roundId: 0n,
      protocol: 1n,
      integrator: 0n,
      isDust: false,
    }),
    event(4, 1, 'Claimed', {
      roundId: 0n,
      user: alice,
      amount: 42n,
      isRefund: false,
    }),
    event(5, 0, 'FeesWithdrawn', { protocolAmount: 1n, integratorAmount: 0n }),
    event(6, 0, 'FeesReleased', {
      roundId: 0n,
      protocol: 0n,
      integrator: 1n,
      isDust: true,
    }),
    event(6, 1, 'Claimed', {
      roundId: 0n,
      user: bob,
      amount: 21n,
      isRefund: false,
    }),
    bet(7, 0, 1n, alice, 2, 9n),
  ];
  const { rpc, chain, values } = fixture(7n, logs);
  const indexed = {
    unsettledDeposits: 9n,
    outstanding: 9n,
    feesAccrued: 1n,
    protocolFeesWithdrawable: 0n,
    integratorFeesWithdrawable: 1n,
  };
  Object.assign(values, indexed, { balanceOf: 11n });
  const { db } = database;
  await createBlitzIndexer({ db, rpc, deployment }).advance(7n);
  const report = vi.fn(async () => {});
  expect(await reconcileBlitz({ db, rpc, deployment, report })).toMatchObject({
    blockNumber: 7n,
    matches: true,
    indexed,
    onchain: indexed,
    balanceSurplus: 1n,
  });
  expect(chain.readContract.mock.calls).toHaveLength(6);
  for (const [read] of chain.readContract.mock.calls)
    expect(read).toHaveProperty('blockNumber', 7n);
  expect(report).not.toHaveBeenCalled();
  Object.assign(values, { balanceOf: 10n, outstanding: 12n });
  expect(await reconcileBlitz({ db, rpc, deployment, report })).toMatchObject({
    matches: false,
    differences: { outstanding: 3n },
    balanceSurplus: -3n,
  });
  expect(report).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'blitz-reconciliation-mismatch',
      details: expect.objectContaining({
        differences: expect.objectContaining({ outstanding: '3' }),
        balanceSurplus: '-3',
      }),
    }),
  );
});

it('同一部署的租约被占用时退出，另一部署仍可推进', async () => {
  const { db } = database;
  const { rpc } = fixture(2n, []);
  const indexer = createBlitzIndexer({ db, rpc, deployment });
  const other = createBlitzIndexer({
    db,
    rpc,
    deployment: { ...deployment, addresses: { blitz: alice } },
  });
  const lease = `blitz-index:${deployment.chainId}:${blitz}`;
  expect(await acquireLease(db, lease, '测试租约', 30_000)).toBe(true);
  try {
    expect(await indexer.advance(2n)).toBeUndefined();
    expect(await other.advance(2n)).toBe(2n);
    expect(await indexer.getCursor()).toBeUndefined();
  } finally {
    await releaseLease(db, lease, '测试租约');
  }
  expect(await indexer.advance(2n)).toBe(2n);
});

it('扫描后达到截止时间时不提交事件及游标', async () => {
  const { db } = database;
  const { rpc, chain } = fixture(2n, []);
  const indexer = createBlitzIndexer({ db, rpc, deployment });
  const startedAt = Date.now() + 1_000;
  const deadline = startedAt + 500;
  const now = vi.spyOn(Date, 'now').mockReturnValue(startedAt);
  const oldLog = bet(2, 0, 0n, alice, 0, 10n);
  try {
    chain.getLogs.mockImplementationOnce(async () => {
      now.mockReturnValue(deadline);
      return [oldLog];
    });
    expect(await indexer.advance(2n, { deadline })).toBe(0n);
  } finally {
    now.mockRestore();
  }
  expect(chain.getLogs).toHaveBeenCalledOnce();
  expect(await indexer.getCursor()).toBeUndefined();
  expect(await db.select().from(blitzEvents)).toEqual([]);
});

it('同部署写事务占用时不等待租约行锁', async () => {
  const { rpc, chain } = fixture(1n, []);
  const lock = vi
    .spyOn(locks, 'tryAdvisoryXactLock')
    .mockResolvedValueOnce(false);
  try {
    const indexer = createBlitzIndexer({ db: database.db, rpc, deployment });
    expect(await indexer.advance()).toBeUndefined();
    expect(chain.getBlock).not.toHaveBeenCalled();
  } finally {
    lock.mockRestore();
  }
});

it('扫描期间分段末区块换链时不提交旧链日志', async () => {
  const { db } = database;
  const { rpc, chain, canonical } = fixture(2n, []);
  const indexer = createBlitzIndexer({ db, rpc, deployment });
  const oldLog = bet(2, 0, 0n, alice, 0, 10n);
  chain.getLogs.mockImplementationOnce(async () => {
    canonical.set(2n, hash(300));
    return [oldLog];
  });
  expect(await indexer.advance(2n)).toBeUndefined();
  expect(chain.getLogs).toHaveBeenCalledOnce();
  expect(await indexer.getCursor()).toBeUndefined();
  expect(await db.select().from(blitzEvents)).toEqual([]);
});
