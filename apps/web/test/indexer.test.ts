import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import {
  decodeEventLog,
  encodeAbiParameters,
  encodeEventTopics,
  parseAbiItem,
  toFunctionSelector,
  toHex,
  zeroAddress,
} from 'viem';
import type { AbiEvent, Address, Hash, Hex, Log } from 'viem';
import { getDeployment } from 'kismet-sdk';
import { createTestDb } from '../src/server/db/testing';
import {
  alerts,
  claims,
  governanceEvents,
  holdings,
  indexCursor,
  invitations,
  inviteCodes,
  markets,
  outcomeSupplies,
  pricePoints,
  questions,
  rawEvents,
  resolutions,
  trades,
  usdcFlows,
} from '../src/server/db/schema';
import { createIndexer, type IndexerRpc } from '../src/server/indexer/indexer';

const address = (value: number) => toHex(value, { size: 20 });
const deployment = { ...getDeployment('release'), startBlock: 1 };
const {
  chainId,
  addresses: { controller, curve, router },
  config: { collateral, treasury },
} = deployment;
const market = address(1);
const alice = address(2);
const recipient = address(3);
const questionId = toHex(1, { size: 32 });
const wad = 10n ** 18n;

function log(
  signature: string,
  args: Record<string, Address | bigint | string | string[]>,
  emitter: Address,
  block: number,
  logIndex: number,
): Log<bigint, number, false> {
  const event = parseAbiItem('event ' + signature) as AbiEvent;
  const inputs = event.inputs.filter((input) => !input.indexed);
  const topics = encodeEventTopics({ abi: [event], args }) as [
    Address,
    ...Address[],
  ];
  const data = encodeAbiParameters(
    inputs,
    inputs.map((input) => args[input.name!]),
  );
  return {
    address: emitter,
    blockHash: toHex(block, { size: 32 }),
    blockNumber: BigInt(block),
    data,
    logIndex,
    transactionHash: toHex(100 + block, { size: 32 }),
    transactionIndex: 0,
    topics,
    removed: false,
  };
}

function ot(
  block: number,
  index: number,
  sender: Address,
  receiver: Address,
  amount: bigint,
  id = 1n,
  caller = sender,
) {
  return log(
    'Transfer(address caller,address indexed sender,address indexed receiver,uint256 indexed id,uint256 amount)',
    { caller, sender, receiver, id, amount },
    market,
    block,
    index,
  );
}

function usdc(
  block: number,
  index: number,
  from: Address,
  to: Address,
  value: bigint,
) {
  return log(
    'Transfer(address indexed from,address indexed to,uint256 value)',
    { from, to, value },
    collateral,
    block,
    index,
  );
}

const open = [
  log(
    'CreateNewQuestionV2(bytes32 indexed questionId,address indexed oracle,address indexed creator,string title,string imageUri,uint96 timestampEnd,string[] outcomeNames,string[] outcomeImageUris,bytes ancillaryData)',
    {
      questionId,
      oracle: alice,
      creator: alice,
      title: '测试市场',
      imageUri: '',
      timestampEnd: 200n,
      outcomeNames: ['是', '否'],
      outcomeImageUris: ['', ''],
      ancillaryData: '0x',
    },
    controller,
    1,
    0,
  ),
  log(
    'CreateNewMarket(address indexed market,address collateral,uint256 parentTokenId,bytes32 questionId,address curve,uint256 timestampStart)',
    {
      market,
      collateral,
      parentTokenId: 0n,
      questionId,
      curve,
      timestampStart: 1n,
    },
    controller,
    1,
    1,
  ),
  usdc(1, 2, alice, market, 101n),
  ot(1, 3, zeroAddress, treasury, wad),
  log(
    'MintSwapV2(address indexed caller,address indexed receiver,uint256 indexed tokenId,uint256 collateralToPool,uint256 otToUser,uint256 collateralToTreasury)',
    {
      caller: controller,
      receiver: treasury,
      tokenId: 1n,
      collateralToPool: 100n,
      otToUser: wad,
      collateralToTreasury: 1n,
    },
    market,
    1,
    4,
  ),
  usdc(1, 5, market, treasury, 1n),
];

interface LogQuery {
  address: Address | Address[];
  fromBlock?: bigint;
  toBlock?: bigint;
  events?: AbiEvent[];
  args?: { from?: Address[]; to?: Address[] };
}

function source(events: Log<bigint, number, false>[], head: bigint) {
  const getLogs = vi.fn(async (parameters: LogQuery) => {
    const address = Array.isArray(parameters.address)
      ? parameters.address
      : [parameters.address];
    const fromBlock = parameters.fromBlock ?? 0n;
    const toBlock = parameters.toBlock ?? head;
    const match = (value: string, candidates?: string[]) =>
      !candidates ||
      candidates.some(
        (candidate) => candidate.toLowerCase() === value.toLowerCase(),
      );
    return events
      .filter(
        (event) =>
          event.blockNumber >= fromBlock &&
          event.blockNumber <= toBlock &&
          match(event.address, address) &&
          (!parameters.events ||
            parameters.events.some(
              (item: AbiEvent) =>
                encodeEventTopics({ abi: [item] })[0] === event.topics[0],
            )) &&
          (!parameters.args?.from ||
            match('0x' + event.topics[1]?.slice(-40), parameters.args.from)) &&
          (!parameters.args?.to ||
            match('0x' + event.topics[2]?.slice(-40), parameters.args.to)),
      )
      .reverse()
      .map((event) =>
        parameters.events
          ? {
              ...event,
              ...decodeEventLog({
                abi: parameters.events,
                topics: event.topics,
                data: event.data,
              }),
            }
          : event,
      );
  });
  const getBlockNumber = vi.fn(async () => head);
  const getTransaction = vi.fn<
    (parameters: { hash: Hash }) => Promise<{ to: Address; input: Hex }>
  >(async () => ({
    to: market,
    input: toFunctionSelector('skim()'),
  }));
  const rpc = {
    getLogs,
    getBlockNumber,
    getBlock: vi.fn(async ({ blockNumber }: { blockNumber: bigint }) => ({
      timestamp: blockNumber * 10n,
    })),
    readContract: vi.fn(async () => 0n),
    getTransaction,
    getTransactionReceipt: vi.fn(),
  } as unknown as IndexerRpc;
  return { getLogs, getBlockNumber, getTransaction, rpc };
}

const resolve = (block: number, previous: bigint, answer: bigint, index = 0) =>
  log(
    'Resolve(bytes32 indexed questionId,uint256 answerPrev,uint256 answerNext)',
    { questionId, answerPrev: previous, answerNext: answer },
    controller,
    block,
    index,
  );

describe('链上索引', () => {
  let fixture: Awaited<ReturnType<typeof createTestDb>>;

  beforeEach(async () => {
    fixture = await createTestDb();
  });
  afterEach(async () => {
    await fixture?.close();
  });

  it.each([
    { code: -32012, message: 'requested range too large' },
    { code: -32005, message: 'block range exceeds provider limit' },
  ])(
    '回补时二分被拒绝的日志范围并只补读缺失时间 %#',
    async (rangeError) => {
      const events = [
        { ...open[0], blockTimestamp: 101n },
        { ...open[1], blockTimestamp: 101n },
        ...open.slice(2).map((entry) => ({ ...entry, blockTimestamp: 101n })),
        resolve(3, 0n, 1n),
        { ...resolve(4, 1n, 2n), blockTimestamp: 404n },
      ];
      const { getLogs, rpc } = source(events, 8n);
      const readLogs = getLogs.getMockImplementation()!;
      let limitFailures = 0;
      getLogs.mockImplementation(async (query) => {
        if (query.toBlock! - query.fromBlock! + 1n > 2n) {
          expect(await fixture.db.select().from(indexCursor)).toEqual([]);
          throw rangeError;
        }
        if (limitFailures++ === 0)
          throw { code: -32005, message: 'rate limit exceeded' };
        if (limitFailures === 2) throw { status: 429 };
        return readLogs(query);
      });
      const indexer = createIndexer({ db: fixture.db, rpc, deployment });
      expect(await indexer.advance(8n, { deadline: Date.now() + 12_000 })).toBe(
        8n,
      );
      expect(await indexer.getCursor()).toMatchObject({
        blockNumber: 8n,
        blockTimestamp: 80n,
      });
      const saved = await fixture.db.select().from(rawEvents);
      expect(saved).toHaveLength(events.length);
      expect(
        saved
          .filter(({ blockNumber }) => blockNumber === 1n)
          .every(({ blockTimestamp }) => blockTimestamp === 101n),
      ).toBe(true);
      expect(saved).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ blockNumber: 3n, blockTimestamp: 30n }),
          expect.objectContaining({ blockNumber: 4n, blockTimestamp: 404n }),
        ]),
      );
      const blockReads = vi
        .mocked(rpc.getBlock)
        .mock.calls.map(([call]) => call?.blockNumber);
      expect(blockReads).toEqual([2n, 3n, 4n, 6n, 8n]);
    },
    15_000,
  );

  it('仅接受钱包直接给 Kismet Router 发出的 USDC 授权回执', async () => {
    const { rpc } = source(open, 2n);
    const indexer = createIndexer({ db: fixture.db, rpc, deployment });
    const receipt = (spender: Address) => ({
      status: 'success', from: alice, to: collateral, blockNumber: 2n,
      blockHash: toHex(2, { size: 32 }), contractAddress: null, cumulativeGasUsed: 25_000n,
      effectiveGasPrice: 40_000_000_000n, gasUsed: 25_000n, logsBloom: toHex(0, { size: 256 }),
      transactionHash: toHex(102, { size: 32 }), transactionIndex: 0, type: 'eip1559',
      logs: [log('Approval(address indexed owner,address indexed spender,uint256 value)',
        { owner: alice, spender, value: 10n }, collateral, 2, 0)],
    }) as Parameters<typeof indexer.isKismetReceipt>[0];
    expect(await indexer.isKismetReceipt(receipt(router))).toBe(true);
    expect(await indexer.isKismetReceipt(receipt(recipient))).toBe(false);
  });

  it('日志已有时间时只读取段尾，且区块跨度最多 10000', async () => {
    const { getLogs, rpc } = source(
      open.map((entry) => ({ ...entry, blockTimestamp: 101n })),
      10_001n,
    );
    const indexer = createIndexer({
      db: fixture.db,
      rpc,
      deployment,
      segmentSize: 20_000,
    });
    expect(await indexer.advance(10_001n)).toBe(10_001n);
    expect(
      getLogs.mock.calls.map(
        ([query]) => query.toBlock! - query.fromBlock! + 1n,
      ),
    ).toEqual(expect.arrayContaining([10_000n, 1n]));
    expect(
      vi.mocked(rpc.getBlock).mock.calls.map(([call]) => call?.blockNumber),
    ).toEqual([10_000n, 10_001n]);
    expect(await fixture.db.select().from(rawEvents)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ blockNumber: 1n, blockTimestamp: 101n }),
      ]),
    );
  });

  it('单块日志仍被节点拒绝时保留已提交水位', async () => {
    const { getLogs, rpc } = source([], 3n);
    const readLogs = getLogs.getMockImplementation()!;
    getLogs.mockImplementation((query) => {
      if (query.toBlock! >= 3n) return Promise.reject({ code: -32012 });
      return readLogs(query);
    });
    const indexer = createIndexer({
      db: fixture.db,
      rpc,
      deployment,
      segmentSize: 2,
    });
    await expect(indexer.advance(3n)).rejects.toMatchObject({
      name: 'IndexerRpcError',
    });
    expect(await indexer.getCursor()).toMatchObject({ blockNumber: 2n });
  });

  it('发现同段新市场，按序记录种子和成交，重复推进、并发推进与重放结果一致', async () => {
    const events = [
      ...open,
      ot(2, 0, zeroAddress, alice, wad),
      usdc(2, 1, router, market, 21n),
      usdc(2, 2, market, treasury, 1n),
      log(
        'MintSwapV2(address indexed caller,address indexed receiver,uint256 indexed tokenId,uint256 collateralToPool,uint256 otToUser,uint256 collateralToTreasury)',
        {
          caller: router,
          receiver: alice,
          tokenId: 1n,
          collateralToPool: 20n,
          otToUser: wad,
          collateralToTreasury: 1n,
        },
        market,
        2,
        3,
      ),
      log(
        'KismetBuy(address indexed user,address indexed market,uint256 indexed tokenId,uint256 paid,uint256 protocolFee,uint256 integratorFee,uint256 otOut)',
        {
          user: alice,
          market,
          tokenId: 1n,
          paid: 23n,
          protocolFee: 1n,
          integratorFee: 2n,
          otOut: wad,
        },
        router,
        2,
        4,
      ),
    ];
    const { rpc, getLogs } = source(events, 2n);
    const { db } = fixture;
    await db
      .insert(inviteCodes)
      .values({ chainId, code: 'invite', owner: recipient });
    await db.insert(invitations).values({
      chainId,
      code: 'invite',
      invitee: alice,
      inviter: recipient,
      bindingBlock: 2n,
      signature: '0x01',
    });
    const indexer = createIndexer({ db, rpc, deployment });
    await Promise.all([indexer.advance(2n), indexer.advance(2n)]);
    expect(getLogs.mock.calls[0][0]).toMatchObject({
      address: controller.toLowerCase(),
      fromBlock: 1n,
    });
    expect(
      getLogs.mock.calls.some(
        ([params]) =>
          Array.isArray(params.address) && params.address.includes(market),
      ),
    ).toBe(true);
    expect(await db.select().from(markets)).toMatchObject([
      { market, totalMarketCap: 120n },
    ]);
    expect(await db.select().from(outcomeSupplies)).toMatchObject([
      { market, tokenId: 1n, supply: 2n * wad },
    ]);
    expect(await db.select().from(holdings)).toHaveLength(2);
    expect(await db.select().from(trades)).toMatchObject([
      { user: alice, collateralAmount: 23n, blockTimestamp: 20n },
    ]);
    expect(await db.select().from(invitations)).toMatchObject([
      { invitee: alice, invalidatedAt: expect.any(Date) },
    ]);
    expect(await db.select().from(pricePoints)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ supply: wad }),
        expect.objectContaining({ supply: 2n * wad }),
      ]),
    );
    const before = await db.select().from(rawEvents);
    expect(before).toHaveLength(events.length);
    await indexer.rebuild();
    expect(await db.select().from(rawEvents)).toEqual(before);
    expect(await db.select().from(markets)).toMatchObject([
      { totalMarketCap: 120n },
    ]);
    expect(await db.select().from(pricePoints)).toHaveLength(2);
  });

  it('数据库故障回滚整段并从上次提交继续', async () => {
    const { rpc } = source([...open, resolve(2, 0n, 1n)], 2n);
    const { db } = fixture;
    const indexer = createIndexer({ db, rpc, deployment, segmentSize: 1 });
    await indexer.advance(1n);
    await db.execute(
      sql`ALTER TABLE ${resolutions} ADD CONSTRAINT test_fail CHECK (answer = 0)`,
    );
    await expect(indexer.advance(2n)).rejects.toThrow();
    expect(await indexer.getCursor()).toMatchObject({ blockNumber: 1n });
    expect(await db.select().from(rawEvents)).toHaveLength(open.length);
    await db.execute(sql`ALTER TABLE ${resolutions} DROP CONSTRAINT test_fail`);
    expect(await indexer.advance(2n)).toBe(2n);
    expect(await db.select().from(resolutions)).toMatchObject([{ answer: 1n }]);
  });

  it('位置和金额来自日志，撤销与路由领奖保持正确归属', async () => {
    const finalise = log(
      'Finalise(bytes32 indexed questionId,uint256 answer)',
      { questionId, answer: 1n },
      controller,
      4,
      1,
    );
    const claim = log(
      'ClaimPayout(address indexed caller,address indexed receiver,uint256 indexed tokenId,uint256 otBurned,uint256 payout)',
      {
        caller: router,
        receiver: recipient,
        tokenId: 1n,
        otBurned: wad,
        payout: 100n,
      },
      market,
      5,
      2,
    );
    const { rpc } = source(
      [
        ...open,
        resolve(2, 0n, 1n),
        resolve(3, 1n, 0n),
        resolve(4, 0n, 1n),
        finalise,
        ot(5, 0, treasury, router, wad, 1n, router),
        ot(5, 1, router, zeroAddress, wad),
        claim,
        usdc(5, 3, market, recipient, 100n),
        usdc(6, 0, alice, market, 7n),
        usdc(7, 0, market, treasury, 7n),
      ],
      7n,
    );
    const { db } = fixture;
    const indexer = createIndexer({ db, rpc, deployment });
    await indexer.advance(3n);
    expect(await db.select().from(questions)).toMatchObject([
      { status: 'unresolved', answer: 0n },
    ]);
    expect(await db.select().from(resolutions)).toContainEqual(
      expect.objectContaining({ kind: 'unresolve' }),
    );
    await indexer.advance(7n);
    expect(await db.select().from(claims)).toMatchObject([
      { claimant: treasury.toLowerCase(), receiver: recipient },
    ]);
    expect(await db.select().from(markets)).toMatchObject([
      { totalMarketCap: 0n },
    ]);
    expect((await db.select().from(usdcFlows)).map((row) => row.kind)).toEqual([
      'accounted',
      'accounted',
      'accounted',
      'external',
      'skim',
    ]);
  });

  it('瞬时 RPC 连续失败记录告警且不推进', async () => {
    const { rpc, getLogs } = source([], 1n);
    getLogs.mockRejectedValue(
      Object.assign(new Error('RPC temporarily unavailable'), { status: 503 }),
    );
    const { db } = fixture;
    const indexer = createIndexer({ db, rpc, deployment, retryDelayMs: 0 });
    await expect(indexer.advance(1n)).rejects.toThrow('索引 RPC');
    expect(getLogs).toHaveBeenCalledTimes(3);
    expect(await indexer.getCursor()).toBeUndefined();
    expect(await db.select().from(alerts)).toHaveLength(1);
    expect(await db.select().from(governanceEvents)).toHaveLength(0);
    expect(chainId).toBe(5042002);
  });

  it('重放保留同段市场部署前转入的 USDC', async () => {
    const deposit = {
      ...usdc(1, 0, alice, market, 9n),
      transactionHash: toHex(501, { size: 32 }),
    };
    const laterOpen = open.map((event) => ({
      ...event,
      logIndex: event.logIndex + 1,
      transactionIndex: 1,
    }));
    const { rpc } = source([deposit, ...laterOpen], 1n);
    const { db } = fixture;
    const indexer = createIndexer({ db, rpc, deployment });
    await indexer.advance(1n);
    const before = await db.select().from(usdcFlows);
    expect(before).toContainEqual(
      expect.objectContaining({
        txHash: deposit.transactionHash,
        market,
        amount: 9n,
        kind: 'external',
      }),
    );
    expect(await db.select().from(markets)).toMatchObject([
      { totalMarketCap: 100n },
    ]);
    await indexer.rebuild();
    expect(await db.select().from(usdcFlows)).toEqual(before);
  });

  it.each(['直接调用', '领奖事件'])(
    '同区块清扫与等额清池根据%s区分',
    async (evidence) => {
      const payoutEvidence = evidence === '领奖事件';
      const skim = usdc(3, 0, market, treasury, 100n);
      const sweep = {
        ...usdc(3, payoutEvidence ? 3 : 1, market, treasury, 100n),
        transactionIndex: 1,
        transactionHash: toHex(502, { size: 32 }),
      };
      const payout = payoutEvidence
        ? [
            ot(3, 1, treasury, zeroAddress, wad, 1n),
            log(
              'ClaimPayout(address indexed caller,address indexed receiver,uint256 indexed tokenId,uint256 otBurned,uint256 payout)',
              {
                caller: treasury,
                receiver: recipient,
                tokenId: 1n,
                otBurned: wad,
                payout: 0n,
              },
              market,
              3,
              2,
            ),
          ].map((event) => ({
            ...event,
            transactionIndex: 1,
            transactionHash: sweep.transactionHash,
          }))
        : [];
      const finalise = log(
        'Finalise(bytes32 indexed questionId,uint256 answer)',
        { questionId, answer: 2n },
        controller,
        2,
        1,
      );
      const { rpc, getTransaction } = source(
        [
          ...open,
          resolve(2, 0n, 2n),
          finalise,
          usdc(2, 2, alice, market, 100n),
          skim,
          ...payout,
          sweep,
        ],
        3n,
      );
      getTransaction.mockImplementation(async ({ hash }) =>
        !payoutEvidence && hash === sweep.transactionHash
          ? {
              to: router,
              input: toFunctionSelector('claimAllSimple(address,address)'),
            }
          : { to: recipient, input: '0x' },
      );
      const { db } = fixture;
      const indexer = createIndexer({ db, rpc, deployment });
      await indexer.advance(3n);
      const assertFlows = async () => {
        const flows = await db.select().from(usdcFlows);
        expect(
          flows.find((flow) => flow.txHash === skim.transactionHash)?.kind,
        ).toBe('skim');
        expect(
          flows.find((flow) => flow.txHash === sweep.transactionHash)?.kind,
        ).toBe('zero-supply');
        expect(await db.select().from(markets)).toMatchObject([
          { totalMarketCap: 0n },
        ]);
      };
      await assertFlows();
      await indexer.rebuild();
      await assertFlows();
    },
  );

  it('采集失败时保留提交水位但记录已观察链头，超过 45 分钟生成延迟告警', async () => {
    const { rpc, getBlockNumber, getLogs } = source(open, 1n);
    const { db } = fixture;
    const indexer = createIndexer({ db, rpc, deployment, retryDelayMs: 0 });
    await indexer.advance(1n);
    const checkpoint = (await indexer.getCursor())!;
    getLogs.mockRejectedValue(
      Object.assign(new Error('RPC temporarily unavailable'), { status: 503 }),
    );
    getBlockNumber.mockResolvedValue(3n);
    await expect(indexer.advance(3n)).rejects.toThrow('索引 RPC');
    expect(await indexer.getCursor()).toMatchObject({
      blockNumber: 1n,
      headBlock: 3n,
      lastSuccessAt: checkpoint.lastSuccessAt,
    });
    await indexer.checkDelay(
      new Date(checkpoint.lastSuccessAt!.getTime() + 45 * 60_000 + 1),
    );
    expect((await db.select().from(alerts)).map((alert) => alert.type)).toEqual(
      ['indexer-rpc', 'indexer-delay'],
    );
  });

  it('索引 RPC 告警经统一通道合并和推送', async () => {
    const { rpc, getBlockNumber } = source(open, 1n);
    const { db } = fixture;
    const push = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubEnv('TELEGRAM_BOT_TOKEN', 'test-token');
    vi.stubEnv('TELEGRAM_CHAT_ID', 'test-chat');
    vi.stubGlobal('fetch', push);
    getBlockNumber.mockRejectedValue(
      Object.assign(new Error('内部 RPC 凭据不应写入告警'), { status: 503 }),
    );
    try {
      const indexer = createIndexer({ db, rpc, deployment, retryDelayMs: 0 });
      await expect(indexer.getHead()).rejects.toThrow('索引 RPC');
      await expect(indexer.getHead()).rejects.toThrow('索引 RPC');
      expect(await db.select().from(alerts)).toMatchObject([
        {
          type: 'indexer-rpc',
          count: 2,
          details: { message: '索引 RPC 调用失败：读取链头' },
        },
      ]);
      expect(push).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  it.each([
    ['一致', 178n, undefined],
    ['有差额', 180n, 'collateral-reconciliation-mismatch'],
    ['RPC 失败', undefined, 'collateral-reconciliation-unknown'],
  ] as const)(
    '按同一游标对未结清市场对账：%s',
    async (_scenario, balance, type) => {
      const { rpc } = source(
        [
          ...open,
          usdc(2, 0, alice, market, 80n),
          usdc(3, 0, market, treasury, 2n),
        ],
        4n,
      );
      const { db } = fixture;
      const indexer = createIndexer({ db, rpc, deployment });
      await indexer.advance(3n);
      const settledMarket = address(30);
      const settledQuestion = toHex(30, { size: 32 });
      const [question] = await db.select().from(questions);
      await db
        .update(questions)
        .set({ status: 'finalised' })
        .where(eq(questions.questionId, questionId));
      await db
        .insert(questions)
        .values({
          ...question,
          questionId: settledQuestion,
          status: 'finalised',
        });
      await db.insert(markets).values({
        chainId,
        market: settledMarket,
        questionId: settledQuestion,
        collateral,
        curve,
        timestampStart: 2n,
        totalMarketCap: 0n,
      });
      await db.insert(usdcFlows).values({
        market,
        chainId,
        txHash: toHex(804, { size: 32 }),
        logIndex: 0,
        transactionIndex: 0,
        blockNumber: 4n,
        blockTimestamp: 40n,
        from: alice,
        to: market,
        amount: 999n,
        kind: 'external',
      });
      const read = vi.mocked(rpc.readContract);
      read.mockClear();
      read.mockImplementation(async ({ functionName }) => {
        if (functionName === 'totalMarketCap') return 100n;
        if (balance === undefined) throw new Error('模拟 RPC 读取失败');
        return balance;
      });

      await indexer.reconcileOutstandingCollateral();
      expect(read.mock.calls).toEqual([
        [
          expect.objectContaining({
            functionName: 'balanceOf',
            args: [market],
            blockNumber: 3n,
          }),
        ],
        [
          expect.objectContaining({
            functionName: 'totalMarketCap',
            address: market,
            blockNumber: 3n,
          }),
        ],
      ]);
      expect(await db.select().from(alerts)).toMatchObject(
        type
          ? [
              {
                type,
                subject: market,
                details: {
                  blockNumber: '3',
                  ...(balance === undefined
                    ? {}
                    : { difference: '2', externalNet: '78' }),
                },
              },
            ]
          : [],
      );
    },
  );
});
