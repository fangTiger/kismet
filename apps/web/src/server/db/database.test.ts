import { sql } from 'drizzle-orm';
import type { PendingTransaction } from 'kismet-sdk/server';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  acquireLease,
  releaseLease,
  renewLease,
  tryAdvisoryXactLock,
} from './locks';
import { rawEvents } from './schema';
import { createDbTransactionSenderPersistence } from './transaction-sender';
import { createTestDb } from './testing';

let fixture: Awaited<ReturnType<typeof createTestDb>>;
const from = '0x00000000000000000000000000000000000000ab';
const firstHash = '0x1234';
const secondHash = '0x5678';

beforeAll(async () => {
  fixture = await createTestDb();
});

afterAll(async () => {
  await fixture?.close();
});

it('迁移实际建表，并约束源事件唯一键', async () => {
  const event = {
    chainId: 31337,
    txHash: '0xaaaa',
    logIndex: 1,
    address: from,
    blockNumber: 20n,
    blockTimestamp: 21n,
    transactionIndex: 0,
    data: '0x',
    topics: [],
    marketPoolAfter: null,
    marketCall: 'claim',
    collateralFromMarket: true,
  } as const;
  await fixture.db.insert(rawEvents).values(event);
  await expect(
    fixture.db.insert(rawEvents).values({ ...event, blockNumber: 22n }),
  ).rejects.toThrow();
  expect(await fixture.db.select().from(rawEvents)).toEqual([
    { ...event, collateralToMarket: false },
  ]);
});

it('租约只有一位持有者，过期可接管且旧持有者不能续租或释放', async () => {
  const { db } = fixture;
  const [a, b] = await Promise.all([
    acquireLease(db, 'index', 'a', 60_000),
    acquireLease(db, 'index', 'b', 60_000),
  ]);
  expect(Number(a) + Number(b)).toBe(1);
  const active = a ? 'a' : 'b';
  expect(await releaseLease(db, 'index', 'other')).toBe(false);
  expect(await renewLease(db, 'index', active, 60_000)).toBe(true);
  await db.execute(
    sql`update job_lock set locked_until = now() - '1 second'::interval`,
  );
  expect(await renewLease(db, 'index', active, 60_000)).toBe(false);
  expect(await acquireLease(db, 'index', 'next', 60_000)).toBe(true);
  expect(await releaseLease(db, 'index', active)).toBe(false);
  expect(await releaseLease(db, 'index', 'next')).toBe(true);
  await expect(
    db.transaction((tx) => tryAdvisoryXactLock(tx, 'index')),
  ).resolves.toBe(true);
});

it('发送器往返保留替换链和 bigint，以地址和 nonce 约束并在退出时释放锁', async () => {
  const { db } = fixture;
  const { lock, store } = createDbTransactionSenderPersistence(db, 31337);
  const record: PendingTransaction = {
    businessKey: 'open:test',
    chainId: 31337,
    from,
    nonce: 2,
    status: 'pending',
    attempts: [
      {
        hash: firstHash,
        rawTransaction: '0xcafe',
        signedAt: 10,
        maxFeePerGas: 2n ** 150n,
        maxPriorityFeePerGas: 1n,
        status: 'signed',
      },
    ],
  };
  const replacement: PendingTransaction = {
    ...record,
    attempts: [
      { ...record.attempts[0], status: 'replaced' },
      {
        ...record.attempts[0],
        hash: secondHash,
        rawTransaction: '0xdead',
        signedAt: 11,
        status: 'broadcast',
        broadcastAt: 12,
        replaces: firstHash,
      },
    ],
  };
  await lock.withLock(from, async () => {
    await store.insert(record);
    await store.update(replacement);
    expect(await store.findByBusinessKey(record.businessKey)).toEqual(
      replacement,
    );
  });
  expect(
    await store.findByNonce('0x00000000000000000000000000000000000000AB', 2),
  ).toEqual(replacement);
  await expect(
    lock.withLock(from, () =>
      store.insert({
        ...record,
        businessKey: 'open:conflict',
        from: '0x00000000000000000000000000000000000000AB',
      }),
    ),
  ).rejects.toThrow();
  expect(await lock.withLock(from, async () => '可重新获得')).toBe(
    '可重新获得',
  );
});

it('同地址并发发送串行，锁内持久化在回调失败后仍然可见', async () => {
  const { lock, store } = createDbTransactionSenderPersistence(
    fixture.db,
    31337,
  );
  let unblock!: () => void;
  let started!: () => void;
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  const order: string[] = [];
  const first = lock.withLock(from, async () => {
    order.push('first');
    await store.insert({
      businessKey: 'resolve:test',
      chainId: 31337,
      from,
      nonce: 3,
      status: 'pending',
      attempts: [
        {
          hash: '0x9abc',
          rawTransaction: '0xabcdef',
          signedAt: 13,
          maxFeePerGas: 10n,
          maxPriorityFeePerGas: 1n,
          status: 'signed',
        },
      ],
    });
    started();
    await gate;
    throw new Error('模拟广播失败');
  });
  await entered;
  const second = lock.withLock(from, async () => {
    order.push('second');
    expect(await store.findByBusinessKey('resolve:test')).toBeDefined();
  });
  try {
    expect(order).toEqual(['first']);
  } finally {
    unblock();
  }
  await expect(first).rejects.toThrow('模拟广播失败');
  await second;
  expect(order).toEqual(['first', 'second']);
});

it('保存已确认回执及嵌套日志，且替换链写入失败会整体回滚', async () => {
  const { db } = fixture;
  const { store } = createDbTransactionSenderPersistence(db, 31337);
  const record: PendingTransaction = {
    businessKey: 'confirm:test',
    chainId: 31337,
    from,
    nonce: 4,
    status: 'pending',
    attempts: [
      {
        hash: '0x9012',
        rawTransaction: '0xabcdef',
        signedAt: 16,
        maxFeePerGas: 10n,
        maxPriorityFeePerGas: 1n,
        status: 'signed',
      },
    ],
  };
  await store.insert(record);
  const receipt: NonNullable<PendingTransaction['receipt']> = {
    blockHash: '0x01',
    blockNumber: 30n,
    contractAddress: null,
    cumulativeGasUsed: 22_000n,
    effectiveGasPrice: 1n,
    from,
    gasUsed: 21_000n,
    logs: [
      {
        address: from,
        blockHash: '0x01',
        blockNumber: 30n,
        data: '0x',
        logIndex: 0,
        removed: false,
        topics: [],
        transactionHash: '0x9012',
        transactionIndex: 0,
      },
    ],
    logsBloom: '0x00',
    status: 'success',
    to: from,
    transactionHash: '0x9012',
    transactionIndex: 0,
    type: 'eip1559',
  };
  const confirmed: PendingTransaction = {
    ...record,
    status: 'confirmed',
    receipt,
    attempts: [{ ...record.attempts[0], status: 'confirmed' }],
  };
  await expect(
    store.update({
      ...confirmed,
      attempts: [{ ...confirmed.attempts[0], rawTransaction: '0xab' }],
    }),
  ).rejects.toThrow('不能更改已持久化的签名记录');
  expect(await store.findByBusinessKey(record.businessKey)).toEqual(record);
  await store.update(confirmed);
  expect(await store.findByBusinessKey(record.businessKey)).toEqual(confirmed);
});
