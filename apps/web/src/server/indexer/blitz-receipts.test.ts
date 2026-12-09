import { blitzDeployment } from 'kismet-sdk';
import {
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionData,
  erc20Abi,
  type TransactionReceipt,
} from 'viem';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { and, eq } from 'drizzle-orm';
import { createTestDb } from '../db/testing';
import { blitzIndexCursor, receiptQueue } from '../db/schema';
import { acquireLease, releaseLease } from '../db/locks';
import { createReceiptHandlers } from './receipt-handlers';
import {
  indexLeaseName,
  processReceiptQueue,
  clearBlitzReceiptQueue,
  type BlitzReceiptIndexer,
  type ReceiptIndexer,
} from './receipts';

vi.setConfig({ testTimeout: 30_000 });

const hash = `0x${'11'.repeat(32)}` as const;
const blockHash = `0x${'22'.repeat(32)}` as const;
const orphanedHash = `0x${'33'.repeat(32)}` as const;
const sender = '0x0000000000000000000000000000000000000011';
const other = '0x0000000000000000000000000000000000000022';
const {
  chainId,
  startBlock,
  addresses: { blitz },
  config: { usdc },
} = blitzDeployment;
const first = BigInt(startBlock);

let fixture: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  fixture = await createTestDb();
});
afterAll(async () => fixture?.close());
beforeEach(async () => {
  await fixture.db.delete(receiptQueue);
  await fixture.db.delete(blitzIndexCursor);
});

function receipt(
  to: TransactionReceipt['to'],
  blockNumber = first,
): TransactionReceipt {
  return {
    blockHash,
    blockNumber,
    contractAddress: null,
    cumulativeGasUsed: 1n,
    effectiveGasPrice: 1n,
    from: sender,
    gasUsed: 1n,
    logs: [],
    logsBloom: '0x',
    status: 'success',
    to,
    transactionHash: hash,
    transactionIndex: 0,
    type: 'eip1559',
  };
}

function setup(value: TransactionReceipt) {
  let cursor: bigint | undefined;
  const indexer = {
    deployment: {
      chainId,
      startBlock: startBlock + 10,
      addresses: { controller: other },
    },
    getCursor: vi.fn(async () => undefined),
    getHead: vi.fn(async () => first + 10_000n),
    getReceipt: vi.fn(async () => value),
    isKismetReceipt: vi.fn(async () => false),
    advance: vi.fn(async (target: bigint) => target),
  } satisfies ReceiptIndexer;
  const blitzIndex = {
    deployment: blitzDeployment,
    getCursor: vi.fn(async () =>
      cursor === undefined
        ? undefined
        : { blockNumber: cursor, blockHash: value.blockHash },
    ),
    getBlockHash: vi.fn(async () => value.blockHash),
    advance: vi.fn<BlitzReceiptIndexer['advance']>(async (target) => {
      cursor = target;
      return target;
    }),
    getTransactionInput: vi.fn<BlitzReceiptIndexer['getTransactionInput']>(
      async () =>
        encodeFunctionData({
          abi: erc20Abi,
          functionName: 'approve',
          args: [blitz, 1n],
        }),
    ),
  };
  const context = { db: fixture.db, indexer, blitz: blitzIndex };
  const handlers = createReceiptHandlers((task) => task(context));
  const post = () =>
    handlers.post(
      new Request('http://localhost/api/index/receipt', {
        method: 'POST',
        body: JSON.stringify({ txHash: hash }),
      }),
    );
  const get = () =>
    handlers.get(new Request('http://localhost/api/index/receipt'), hash);
  return { indexer, blitzIndex, context, post, get };
}

describe('Blitz 回执即时入库', () => {
  it('以 Blitz 起点校验，并在市场租约占用时推进 Blitz 水位', async () => {
    const { post, get, indexer, blitzIndex } = setup(receipt(blitz));
    const marketLease = indexLeaseName(indexer.deployment);
    await acquireLease(fixture.db, marketLease, 'fixture-market', 30_000);
    try {
      expect(await (await post()).json()).toEqual({
        status: 'indexed',
        blockNumber: first.toString(),
      });
      expect(await (await get()).json()).toEqual({
        status: 'indexed',
        blockNumber: first.toString(),
      });
      expect(indexer.advance).not.toHaveBeenCalled();
      expect(blitzIndex.advance).toHaveBeenCalledOnce();
    } finally {
      await releaseLease(fixture.db, marketLease, 'fixture-market');
    }
  });

  it('只接受 USDC 对 Blitz 的 approve', async () => {
    const value = receipt(usdc);
    value.logs = [
      {
        address: usdc,
        blockHash,
        blockNumber: first,
        data: encodeAbiParameters([{ type: 'uint256' }], [1n]),
        logIndex: 0,
        removed: false,
        topics: encodeEventTopics({
          abi: erc20Abi,
          eventName: 'Approval',
          args: { owner: sender, spender: blitz },
        }) as TransactionReceipt['logs'][number]['topics'],
        transactionHash: hash,
        transactionIndex: 0,
      },
    ];
    const { post, blitzIndex } = setup(value);
    expect((await post()).status).toBe(200);
    blitzIndex.getTransactionInput.mockResolvedValueOnce(
      encodeFunctionData({
        abi: erc20Abi,
        functionName: 'approve',
        args: [other, 1n],
      }),
    );
    expect((await post()).status).toBe(400);
    value.logs[0].address = other;
    expect((await post()).status).toBe(400);
  });

  it('拒绝通过其他合约调用 Blitz 的回执及早于 Blitz 部署的回执', async () => {
    const value = receipt(other);
    value.logs = [
      {
        address: blitz,
        blockHash,
        blockNumber: first,
        data: '0x',
        logIndex: 0,
        removed: false,
        topics: [],
        transactionHash: hash,
        transactionIndex: 0,
      },
    ];
    const { post, blitzIndex } = setup(value);
    expect((await post()).status).toBe(400);
    const early = setup(receipt(blitz, first - 1n));
    expect((await early.post()).status).toBe(400);
    expect(blitzIndex.advance).not.toHaveBeenCalled();
  });

  it('市场追平时保留 Blitz 排队回执', async () => {
    const target = first + 5000n;
    const { post, get, context, blitzIndex } = setup(receipt(blitz, target));
    const queued = {
      status: 'queued',
      blockNumber: null,
      receiptBlockNumber: target.toString(),
    };
    expect(await (await post()).json()).toEqual(queued);
    await processReceiptQueue(context);
    expect(await (await get()).json()).toEqual(queued);
    await fixture.db.insert(blitzIndexCursor).values({
      chainId,
      verifyingContract: blitz.toLowerCase() as `0x${string}`,
      blockNumber: target,
      blockHash,
      blockTimestamp: 1n,
    });
    await clearBlitzReceiptQueue(
      fixture.db,
      blitzDeployment,
      await blitzIndex.advance(target, { deadline: Infinity }),
    );
    const remaining = await fixture.db
      .select()
      .from(receiptQueue)
      .where(
        and(eq(receiptQueue.chainId, chainId), eq(receiptQueue.txHash, hash)),
      );
    expect(remaining).toEqual([]);
    expect(await (await get()).json()).toEqual({
      status: 'indexed',
      blockNumber: target.toString(),
    });
  });

  it('同高度重组后以新链检查点重新索引并更新回执状态', async () => {
    const { post, get, blitzIndex } = setup(receipt(blitz));
    blitzIndex.getCursor.mockResolvedValue({
      blockNumber: first,
      blockHash: orphanedHash,
    });
    expect((await get()).status).toBe(404);
    blitzIndex.advance.mockResolvedValueOnce(undefined);
    expect(await (await post()).json()).toEqual({
      status: 'queued',
      blockNumber: null,
      receiptBlockNumber: first.toString(),
    });
    expect(blitzIndex.advance).toHaveBeenCalledOnce();
    expect(await (await get()).json()).toEqual({
      status: 'queued',
      blockNumber: null,
      receiptBlockNumber: first.toString(),
    });
    blitzIndex.getCursor.mockResolvedValue({ blockNumber: first, blockHash });
    const indexed = await get();
    expect(indexed.headers.get('Cache-Control')).toBe('no-store');
    expect(await indexed.json()).toEqual({
      status: 'indexed',
      blockNumber: first.toString(),
    });
  });

  it('链读期间数据库回滚时不使用已核对但被移除的游标', async () => {
    const { get, blitzIndex } = setup(receipt(blitz));
    blitzIndex.getCursor.mockResolvedValue({ blockNumber: first, blockHash });
    blitzIndex.getBlockHash.mockImplementationOnce(async () => {
      blitzIndex.getCursor.mockResolvedValue(undefined);
      return blockHash;
    });
    expect((await get()).status).toBe(404);
  });
});
