import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import type { Address, Hash, TransactionReceipt } from 'viem';
import { arcReceiptHandlers, createReceiptHandlers } from './receipt-handlers';
import { acquireLease, releaseLease } from '../db/locks';
import { auditLog, jobLock, rawEvents, receiptQueue } from '../db/schema';
import { createTestDb } from '../db/testing';
import {
  indexLeaseName,
  processReceiptQueue,
  type ReceiptIndexer,
} from './receipts';

const router: Address = '0x0000000000000000000000000000000000000001';
const sender: Address = '0x0000000000000000000000000000000000000002';
const hash: Hash = `0x${'ab'.repeat(32)}`;
const unknownHash: Hash = `0x${'cd'.repeat(32)}`;
const deployment = {
  chainId: 31337,
  startBlock: 10,
  addresses: { controller: router },
};

function makeReceipt(
  blockNumber: bigint,
  status: TransactionReceipt['status'] = 'success',
): TransactionReceipt {
  return {
    blockHash: unknownHash,
    blockNumber,
    contractAddress: null,
    cumulativeGasUsed: 1n,
    effectiveGasPrice: 1n,
    from: sender,
    gasUsed: 1n,
    logs: [],
    logsBloom: '0x',
    status,
    to: router,
    transactionHash: hash,
    transactionIndex: 0,
    type: 'eip1559',
  };
}

function makeIndexer(blockNumber: bigint) {
  let indexedBlock: bigint | undefined;
  return {
    deployment,
    getCursor: vi.fn(async () =>
      indexedBlock === undefined ? undefined : { blockNumber: indexedBlock },
    ),
    getHead: vi.fn<ReceiptIndexer['getHead']>(async () => blockNumber + 5n),
    getReceipt: vi.fn<ReceiptIndexer['getReceipt']>(async (value) =>
      value === hash ? makeReceipt(blockNumber) : undefined,
    ),
    isKismetReceipt: vi.fn<ReceiptIndexer['isKismetReceipt']>(async () => true),
    advance: vi.fn<ReceiptIndexer['advance']>(async (target) => {
      indexedBlock = target;
      return target;
    }),
  } satisfies ReceiptIndexer;
}

function postRequest(txHash: string) {
  return new Request('http://localhost/api/index/receipt', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ txHash }),
  });
}

function statusRequest(txHash: string = hash) {
  return new Request(`http://localhost/api/index/receipt/${txHash}`);
}

describe('回执即时入库', () => {
  let fixture: Awaited<ReturnType<typeof createTestDb>>;

  beforeEach(async () => {
    fixture = await createTestDb();
  });

  afterEach(async () => {
    await fixture?.close();
    vi.unstubAllEnvs();
  });

  function setup(blockNumber: bigint) {
    const indexer = makeIndexer(blockNumber);
    const context = { db: fixture.db, indexer };
    const handlers = createReceiptHandlers((task) => task(context));
    return { indexer, context, handlers };
  }

  it('回执状态读取在数据库连接断开时重新打开上下文', async () => {
    const indexer = makeIndexer(12n);
    const useContext = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error(), { code: '08006' }))
      .mockImplementation((task) => task({ db: fixture.db, indexer }));
    await fixture.db
      .insert(receiptQueue)
      .values({ chainId: deployment.chainId, txHash: hash, blockNumber: 12n });
    const handler = createReceiptHandlers(useContext);
    const response = await handler.get(statusRequest(), hash);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: 'queued' });
    expect(useContext).toHaveBeenCalledTimes(2);
  });

  it('在默认差距上限处推进并返回可作为 minBlock 的已索引水位', async () => {
    const { handlers, indexer } = setup(5009n);
    const response = await handlers.post(
      postRequest(hash.toUpperCase().replace('0X', '0x')),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({
      status: 'indexed',
      blockNumber: '5009',
    });
    expect(indexer.advance).toHaveBeenCalledOnce();
    expect(indexer.advance.mock.calls[0][0]).toBe(5009n);

    expect((await handlers.post(postRequest(hash))).status).toBe(200);
    expect(indexer.advance).toHaveBeenCalledOnce();
    expect(await fixture.db.select().from(receiptQueue)).toEqual([]);
  });

  it('距离超过上限时幂等入队，调度追平后清理队列并可按哈希轮询', async () => {
    const { handlers, indexer, context } = setup(5010n);
    const response = await handlers.post(postRequest(hash));
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({
      status: 'queued',
      blockNumber: null,
      receiptBlockNumber: '5010',
    });
    expect((await handlers.post(postRequest(hash))).status).toBe(202);
    expect(await fixture.db.select().from(receiptQueue)).toHaveLength(1);
    expect(indexer.advance).not.toHaveBeenCalled();

    const queued = await handlers.get(statusRequest(), hash);
    expect(queued.status).toBe(200);
    expect(queued.headers.get('Cache-Control')).toBe(
      'public, s-maxage=5, stale-while-revalidate=5',
    );
    expect(await queued.json()).toEqual({
      status: 'queued',
      blockNumber: null,
      receiptBlockNumber: '5010',
    });

    await processReceiptQueue(context);
    expect(indexer.advance.mock.calls[0][0]).toBe(5015n);
    expect(await fixture.db.select().from(receiptQueue)).toEqual([]);
    const indexed = await handlers.get(statusRequest(), hash);
    expect(await indexed.json()).toEqual({
      status: 'indexed',
      blockNumber: '5015',
    });
  });

  it('调度持有租约时回执入队，轮询报告当前水位', async () => {
    const { handlers, indexer, context } = setup(18n);
    indexer.getCursor.mockResolvedValue({ blockNumber: 11n });
    const lease = indexLeaseName(deployment);
    expect(await acquireLease(fixture.db, lease, 'scheduler', 30_000)).toBe(
      true,
    );
    try {
      expect((await handlers.post(postRequest(hash))).status).toBe(202);
      expect(indexer.advance).not.toHaveBeenCalled();
      expect(await processReceiptQueue(context)).toBeUndefined();
      expect(indexer.getHead).not.toHaveBeenCalled();
      expect(await (await handlers.get(statusRequest(), hash)).json()).toEqual({
        status: 'queued',
        blockNumber: '11',
        receiptBlockNumber: '18',
      });
    } finally {
      await releaseLease(fixture.db, lease, 'scheduler');
    }
  });

  it('推进用完预算后保存已完成的水位并排队', async () => {
    const { handlers, indexer } = setup(18n);
    indexer.advance.mockImplementationOnce(async () => {
      indexer.getCursor.mockResolvedValue({ blockNumber: 14n });
      return 14n;
    });
    const response = await handlers.post(postRequest(hash));
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({
      status: 'queued',
      blockNumber: '14',
      receiptBlockNumber: '18',
    });
    expect(
      await acquireLease(
        fixture.db,
        indexLeaseName(deployment),
        'scheduler',
        30_000,
      ),
    ).toBe(true);
  });

  it('读到有效回执时已用尽时间预算则只入队', async () => {
    const { indexer, context } = setup(18n);
    const handlers = createReceiptHandlers((task) => task(context), {
      budgetMs: 0,
    });
    const result = await handlers.post(postRequest(hash));
    expect(result.status).toBe(202);
    expect(indexer.getReceipt).toHaveBeenCalledOnce();
    expect(indexer.advance).not.toHaveBeenCalled();
    expect(await fixture.db.select().from(receiptQueue)).toHaveLength(1);
  });

  it('单段 RPC 退避超过 30 秒后租约仍允许提交', async () => {
    const { context, indexer } = setup(18n);
    const deadline = Date.now() + 60_000;
    const name = indexLeaseName(deployment);
    indexer.advance.mockImplementationOnce(async (target, options) => {
      expect(await options?.canContinue()).toBe(true);
      // 模拟数据库时钟在段读取期间走过 31 秒。
      await fixture.db
        .update(jobLock)
        .set({
          lockedUntil: sql`${jobLock.lockedUntil} - interval '31 seconds'`,
        })
        .where(eq(jobLock.name, name));
      expect(await options?.canContinue()).toBe(true);
      return target;
    });
    expect(await processReceiptQueue(context, { deadline })).toBe(23n);
  });

  it('验证与推进各有期限，调度链头查询沿用调度期限', async () => {
    const { handlers, context, indexer } = setup(18n);
    expect((await handlers.post(postRequest(hash))).status).toBe(200);
    const validationDeadline = indexer.getReceipt.mock.calls[0][1];
    expect(validationDeadline).toEqual(expect.any(Number));
    expect(indexer.isKismetReceipt.mock.calls[0][1]).toBe(validationDeadline);
    expect(indexer.advance.mock.calls[0][1]?.deadline).toBe(
      validationDeadline! - 15_000,
    );

    const tickDeadline = Date.now() + 30_000;
    await processReceiptQueue(context, { deadline: tickDeadline });
    expect(indexer.getHead).toHaveBeenCalledWith(tickDeadline);
  });

  it('回执写入按链上发件人限流并记审计，受限地区不调用链', async () => {
    const { context, indexer } = setup(18n);
    const handlers = createReceiptHandlers((task) => task(context), {
      writePolicy: { restrictedCountries: ['US'], addressLimit: 1 },
    });
    vi.stubEnv('TRUST_PROXY', 'true');
    const blocked = postRequest(hash);
    blocked.headers.set('x-vercel-ip-country', 'US');
    expect((await handlers.post(blocked)).status).toBe(451);
    expect(indexer.getReceipt).not.toHaveBeenCalled();
    expect((await handlers.post(postRequest(hash))).status).toBe(200);
    expect((await handlers.post(postRequest(hash))).status).toBe(429);
    expect(await fixture.db.select().from(auditLog)).toMatchObject([
      { actor: sender, action: 'user.index_receipt', txHash: hash },
    ]);
  });

  it('非 staging 的 Vercel Preview 拒绝回执写入', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'feature/receipt');
    const result = await arcReceiptHandlers.post(postRequest(hash));
    expect(result.status).toBe(403);
    expect(result.headers.get('Cache-Control')).toBe('no-store');
  });

  it('查询与队列清理并发时不会把已入队回执视为不存在', async () => {
    const { handlers, indexer } = setup(18n);
    await fixture.db.insert(receiptQueue).values({
      chainId: deployment.chainId,
      txHash: hash,
      blockNumber: 18n,
    });
    indexer.getCursor.mockImplementationOnce(async () => {
      await fixture.db.delete(receiptQueue);
      return { blockNumber: 14n };
    });

    const result = await handlers.get(statusRequest(), hash);
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({
      status: 'queued',
      receiptBlockNumber: '18',
    });
  });

  it('凭已覆盖的原始日志查询回执时无需访问 RPC', async () => {
    const { handlers, indexer } = setup(18n);
    indexer.getCursor.mockResolvedValue({ blockNumber: 19n });
    await fixture.db.insert(rawEvents).values({
      chainId: deployment.chainId,
      txHash: hash,
      logIndex: 0,
      transactionIndex: 0,
      blockNumber: 18n,
      blockTimestamp: 1n,
      address: router,
      topics: [],
      data: '0x',
    });
    const result = await handlers.get(statusRequest(), hash);
    expect(await result.json()).toEqual({
      status: 'indexed',
      blockNumber: '19',
    });
    expect(indexer.getReceipt).not.toHaveBeenCalled();
  });

  it('拒绝未知、失败或与 Kismet 无关的回执', async () => {
    const { handlers, indexer } = setup(18n);
    expect((await handlers.post(postRequest(unknownHash))).status).toBe(400);
    indexer.getReceipt.mockResolvedValueOnce(makeReceipt(18n, 'reverted'));
    expect((await handlers.post(postRequest(hash))).status).toBe(400);
    indexer.isKismetReceipt.mockResolvedValueOnce(false);
    expect((await handlers.post(postRequest(hash))).status).toBe(400);
    expect(indexer.advance).not.toHaveBeenCalled();
    expect(await fixture.db.select().from(receiptQueue)).toEqual([]);
    expect(
      (await handlers.get(statusRequest(unknownHash), unknownHash)).status,
    ).toBe(404);
  });

  it('参数校验和限流接入点在打开数据库前生效', async () => {
    const openedDb = vi.fn();
    const rateLimit = vi.fn(async () => false);
    const handlers = createReceiptHandlers(
      () => {
        openedDb();
        throw new Error('请求不应访问数据库');
      },
      { rateLimit },
    );
    expect((await handlers.post(postRequest('无效哈希'))).status).toBe(400);
    expect((await handlers.get(statusRequest('bad'), 'bad')).status).toBe(400);
    expect(rateLimit).not.toHaveBeenCalled();
    expect((await handlers.post(postRequest(hash))).status).toBe(429);
    expect((await handlers.get(statusRequest(), hash)).status).toBe(429);
    expect(rateLimit).toHaveBeenCalledTimes(2);
    expect(openedDb).not.toHaveBeenCalled();
  });
});
