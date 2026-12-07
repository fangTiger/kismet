import { eq, sql } from 'drizzle-orm';
import { setTimeout as delay } from 'node:timers/promises';
import {
  ftControllerV2Abi,
  ftDisputeRegistryAbi,
  ftMarketV2Abi,
  kismetAdaptorAbi,
  kismetBadgeAbi,
  kismetRouterAbi,
  powerCurveAbi,
  powerCurveParams,
  quoteBuyWithCollateral,
} from 'kismet-sdk';
import {
  createPublicClient,
  createTestClient,
  erc20Abi,
  http,
  parseEventLogs,
  parseGwei,
  parseEther,
  type EIP1193RequestFn,
  type Address,
  type Hash,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';
import { createTransactionSender } from 'kismet-sdk/server';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createTestDb } from '../src/server/db/testing';
import {
  alerts,
  auditLog,
  badges,
  claims,
  disputes,
  governanceEvents,
  holdings,
  markets,
  outcomes,
  pendingTx,
  outcomeSupplies,
  pricePoints,
  questions,
  rawEvents,
  receiptQueue,
  resolutions,
  trades,
  usdcFlows,
} from '../src/server/db/schema';
import { acquireLease, releaseLease } from '../src/server/db/locks';
import { createIndexer } from '../src/server/indexer/indexer';
import { createReceiptHandlers } from '../src/server/indexer/receipt-handlers';
import {
  indexLeaseName,
  processReceiptQueue,
  submitReceipt,
} from '../src/server/indexer/receipts';
import { createAnvilFixture } from './anvil-fixture';
import { createDbTransactionSenderPersistence } from '../src/server/db/transaction-sender';
import {
  createOperationsSender,
  reportExternalNonce,
} from '../src/server/operations/sender';
import { createMarketOperations } from '../src/server/operations/markets';
import {
  createQuestionBank,
  questionInputSchema,
} from '../src/server/operations/questions';
import { createAlertSink } from '../src/server/monitoring/alerts';
import { createRpcHandler } from '../src/server/api/rpc';
import { readTradeQuote } from '../src/lib/trade/chain';
import { tradeError } from '../src/lib/trade/errors';

let fixture: Awaited<ReturnType<typeof createAnvilFixture>>;

beforeAll(async () => {
  fixture = await createAnvilFixture();
}, 210_000);

afterAll(async () => {
  await fixture?.stop();
});

const marketContract = (address: Address) =>
  ({ address, abi: ftMarketV2Abi }) as const;

async function openIndexer() {
  const database = await createTestDb();
  const rpc = createPublicClient({
    chain: foundry,
    transport: http(fixture.rpcUrl),
  });
  const indexer = createIndexer({
    db: database.db,
    rpc,
    deployment: fixture.deployment,
    segmentSize: 9,
  });
  return { ...database, rpc, indexer };
}

function receiptRequest(txHash: Hash) {
  return new Request('http://localhost/api/index/receipt', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ txHash }),
  });
}

it('实测 Anvil 日志区块时间并核对索引投影', async () => {
  const { db, rpc, indexer, close } = await openIndexer();
  try {
    const blockNumber = fixture.buy.blockNumber;
    const logs = await rpc.getLogs({
      fromBlock: blockNumber,
      toBlock: blockNumber,
    });
    const block = await rpc.getBlock({ blockNumber });
    expect(logs.length).toBeGreaterThan(0);
    const present = logs.filter((entry) => entry.blockTimestamp != null);
    console.info(
      JSON.stringify({
        scope: 'anvil-test',
        operation: 'eth_getLogs',
        logs: logs.length,
        timestamps: present.length,
      }),
    );
    for (const entry of present)
      expect(entry.blockTimestamp).toBe(block.timestamp);
    expect(await indexer.advance(blockNumber)).toBe(blockNumber);
    const events = await db
      .select()
      .from(rawEvents)
      .where(eq(rawEvents.blockNumber, blockNumber));
    expect(events.length).toBeGreaterThan(0);
    for (const event of events)
      expect(event.blockTimestamp).toBe(block.timestamp);
  } finally {
    await close();
  }
});

it('回执即时推进、入队与调度处理复用游标，并在数据库写入失败后按序补齐', async () => {
  const { db, indexer, close } = await openIndexer();
  try {
    const context = { db, indexer };
    const handlers = createReceiptHandlers((task) => task(context));
    const first = await handlers.post(
      receiptRequest(fixture.buy.transactionHash),
    );
    expect(first.status).toBe(200);
    expect(first.headers.get('Cache-Control')).toBe('no-store');
    expect(await first.json()).toEqual({
      status: 'indexed',
      blockNumber: fixture.buy.blockNumber.toString(),
    });
    const initialTrades = await db.select().from(trades);
    expect(initialTrades).toMatchObject([
      { txHash: fixture.buy.transactionHash },
    ]);
    const eventsBeforeFailure = await db
      .select()
      .from(rawEvents)
      .orderBy(rawEvents.blockNumber, rawEvents.logIndex);

    const queued = {
      status: 'queued',
      blockNumber: fixture.buy.blockNumber.toString(),
      receiptBlockNumber: fixture.sell.blockNumber.toString(),
    };
    expect(
      await submitReceipt(context, fixture.sell.transactionHash, {
        maxBlockDistance: 0n,
      }),
    ).toEqual(queued);

    const lease = indexLeaseName(fixture.deployment);
    expect(await acquireLease(db, lease, 'integration-test', 30_000)).toBe(
      true,
    );
    try {
      const busy = await handlers.post(
        receiptRequest(fixture.sell.transactionHash),
      );
      expect(busy.status).toBe(202);
      expect(await busy.json()).toEqual(queued);
      expect(await db.select().from(receiptQueue)).toHaveLength(1);
    } finally {
      await releaseLease(db, lease, 'integration-test');
    }

    await db.execute(
      sql`ALTER TABLE trade ADD CONSTRAINT reject_sell CHECK (side <> 'sell')`,
    );
    await expect(indexer.advance(fixture.sell.blockNumber)).rejects.toThrow();
    expect(await indexer.getCursor()).toMatchObject({
      blockNumber: fixture.buy.blockNumber,
    });
    expect(
      await db
        .select()
        .from(rawEvents)
        .orderBy(rawEvents.blockNumber, rawEvents.logIndex),
    ).toEqual(eventsBeforeFailure);
    expect(await db.select().from(trades)).toEqual(initialTrades);
    await db.execute(sql`ALTER TABLE trade DROP CONSTRAINT reject_sell`);

    const head = fixture.timeoutSettlement.blockNumber;
    await expect(processReceiptQueue(context)).resolves.toBe(head);
    expect(await db.select().from(receiptQueue)).toEqual([]);
    const status = await handlers.get(
      new Request(
        `http://localhost/api/index/receipt/${fixture.sell.transactionHash}`,
      ),
      fixture.sell.transactionHash,
    );
    expect(status.status).toBe(200);
    expect(await status.json()).toEqual({
      status: 'indexed',
      blockNumber: head.toString(),
    });
    const completedTrades = await db
      .select()
      .from(trades)
      .orderBy(trades.blockNumber, trades.logIndex);
    expect(completedTrades).toHaveLength(4);
    expect(completedTrades[0]).toEqual(initialTrades[0]);
    expect(completedTrades[1]).toMatchObject({
      txHash: fixture.sell.transactionHash,
    });
    await expect(processReceiptQueue(context)).resolves.toBe(head);
    expect(
      await db
        .select()
        .from(trades)
        .orderBy(trades.blockNumber, trades.logIndex),
    ).toEqual(completedTrades);
  } finally {
    await close();
  }
}, 30_000);

it('索引完整市场生命周期，并以历史区块和最新链上状态验证全量重建', async () => {
  const { db, rpc, indexer, close } = await openIndexer();
  const { normal, timeout, zeroSupply, deployment } = fixture;
  const { treasury, collateral } = deployment.config;
  const controllerContract = {
    address: deployment.addresses.controller,
    abi: ftControllerV2Abi,
  } as const;
  const collateralContract = { address: collateral, abi: erc20Abi } as const;
  const routerAddress = deployment.addresses.router;
  try {
    await indexer.advance(fixture.unresolve.blockNumber);
    const revoked = (await db.select().from(questions)).find(
      ({ questionId }) => questionId === normal.questionId,
    );
    expect(revoked).toMatchObject({ answer: 0n, status: 'unresolved' });
    expect(
      await rpc.readContract({
        ...controllerContract,
        functionName: 'getOutcomeAnswer',
        args: [normal.questionId],
        blockNumber: fixture.unresolve.blockNumber,
      }),
    ).toBe(0n);

    const head = await indexer.getHead();
    await indexer.advance(head);

    async function snapshot() {
      return {
        questions: await db
          .select()
          .from(questions)
          .orderBy(questions.questionId),
        outcomes: await db
          .select()
          .from(outcomes)
          .orderBy(outcomes.questionId, outcomes.tokenId),
        markets: await db.select().from(markets).orderBy(markets.market),
        supplies: await db
          .select()
          .from(outcomeSupplies)
          .orderBy(outcomeSupplies.market, outcomeSupplies.tokenId),
        holdings: await db
          .select()
          .from(holdings)
          .orderBy(holdings.market, holdings.tokenId, holdings.address),
        trades: await db
          .select()
          .from(trades)
          .orderBy(trades.blockNumber, trades.logIndex),
        prices: await db
          .select()
          .from(pricePoints)
          .orderBy(pricePoints.blockNumber, pricePoints.logIndex),
        resolutions: await db
          .select()
          .from(resolutions)
          .orderBy(resolutions.blockNumber, resolutions.logIndex),
        disputes: await db
          .select()
          .from(disputes)
          .orderBy(disputes.blockNumber, disputes.logIndex),
        claims: await db
          .select()
          .from(claims)
          .orderBy(claims.blockNumber, claims.logIndex),
        badges: await db.select().from(badges).orderBy(badges.tokenId),
        governance: await db
          .select()
          .from(governanceEvents)
          .orderBy(governanceEvents.blockNumber, governanceEvents.logIndex),
        flows: await db
          .select()
          .from(usdcFlows)
          .orderBy(usdcFlows.blockNumber, usdcFlows.logIndex),
        raw: await db
          .select()
          .from(rawEvents)
          .orderBy(rawEvents.blockNumber, rawEvents.logIndex),
      };
    }
    const state = await snapshot();
    expect(state.raw[0]?.blockNumber).toBeGreaterThanOrEqual(
      BigInt(deployment.startBlock),
    );
    expect(state.markets).toHaveLength(3);
    expect(state.questions).toHaveLength(3);
    expect(state.outcomes).toHaveLength(6);
    expect(state.supplies).toHaveLength(6);

    for (const [market, expectedStatus] of [
      [normal, 'finalised'],
      [timeout, 'timeout'],
      [zeroSupply, 'finalised'],
    ] as const) {
      const address = market.address.toLowerCase();
      const contract = marketContract(market.address);
      const [chainState, balance] = await Promise.all([
        rpc.readContract({ ...contract, functionName: 'readState' }),
        rpc.readContract({
          ...collateralContract,
          functionName: 'balanceOf',
          args: [market.address],
        }),
      ]);
      expect(chainState.isFinalised).toBe(true);
      expect(
        state.questions.find(
          ({ questionId }) => questionId === market.questionId,
        ),
      ).toMatchObject({
        status: expectedStatus,
        answer: chainState.answer,
        timestampEnd: chainState.timestampEnd,
      });
      expect(
        state.outcomes.filter(
          ({ questionId }) => questionId === market.questionId,
        ),
      ).toMatchObject([
        { tokenId: 1n, name: '是' },
        { tokenId: 2n, name: '否' },
      ]);
      expect(
        state.markets.find(({ market: current }) => current === address),
      ).toMatchObject({
        questionId: market.questionId,
        totalMarketCap: chainState.totalMarketCap,
        timestampStart: chainState.timestampStart,
      });

      const flows = state.flows.filter(
        ({ market: current }) => current === address,
      );
      const discrepancy = flows.reduce(
        (sum, flow) =>
          sum +
          (flow.kind === 'external'
            ? flow.amount
            : flow.kind === 'skim'
              ? -flow.amount
              : 0n),
        0n,
      );
      expect(balance - chainState.totalMarketCap).toBe(discrepancy);
      expect(await indexer.reconcileCollateral(market.address)).toMatchObject({
        balance,
        pool: chainState.totalMarketCap,
        externalNet: discrepancy,
        matches: true,
      });

      for (const tokenId of [1n, 2n]) {
        const [supply, seed] = await Promise.all([
          rpc.readContract({
            ...contract,
            functionName: 'totalSupply',
            args: [tokenId],
          }),
          rpc.readContract({
            ...contract,
            functionName: 'balanceOf',
            args: [treasury, tokenId],
            blockNumber: market.receipt.blockNumber,
          }),
        ]);
        expect(seed).toBe(fixture.seed);
        expect(state.prices).toContainEqual(
          expect.objectContaining({
            market: address,
            tokenId,
            supply: seed,
            txHash: market.receipt.transactionHash,
          }),
        );
        expect(state.supplies).toContainEqual(
          expect.objectContaining({ market: address, tokenId, supply }),
        );
        for (const account of [treasury, fixture.trader, routerAddress]) {
          const amount = await rpc.readContract({
            ...contract,
            functionName: 'balanceOf',
            args: [account, tokenId],
          });
          const holding = state.holdings.find(
            (row) =>
              row.market === address &&
              row.tokenId === tokenId &&
              row.address === account.toLowerCase(),
          );
          expect(holding?.amount ?? 0n).toBe(amount);
        }
      }
    }

    expect(state.trades).toHaveLength(4);
    for (const [receipt, side] of [
      [fixture.buy, 'buy'],
      [fixture.sell, 'sell'],
      [fixture.zeroSupplyBuy, 'buy'],
      [fixture.zeroSupplySell, 'sell'],
    ] as const) {
      const row = state.trades.find(
        ({ txHash }) => txHash === receipt.transactionHash,
      );
      const [event] = parseEventLogs({
        abi: kismetRouterAbi,
        eventName: ['KismetBuy', 'KismetSell'],
        logs: receipt.logs,
      });
      expect(event).toBeDefined();
      expect(row).toMatchObject({
        side,
        user: event.args.user.toLowerCase(),
        market: event.args.market.toLowerCase(),
        tokenId: event.args.tokenId,
        protocolFee: event.args.protocolFee,
        integratorFee: event.args.integratorFee,
        collateralAmount:
          event.eventName === 'KismetBuy'
            ? event.args.paid
            : event.args.netProceeds,
        otAmount:
          event.eventName === 'KismetBuy' ? event.args.otOut : event.args.otIn,
      });
    }

    expect(state.prices).toHaveLength(10);
    for (const point of state.prices) {
      const [supply, price] = await Promise.all([
        rpc.readContract({
          ...marketContract(point.market),
          functionName: 'totalSupply',
          args: [point.tokenId],
          blockNumber: point.blockNumber,
        }),
        rpc.readContract({
          address: fixture.curve,
          abi: powerCurveAbi,
          functionName: 'simMarginalPrice',
          args: [point.supply],
        }),
      ]);
      expect(point.supply).toBe(supply);
      expect(point.price).toBe(price);
    }

    expect(
      state.resolutions.filter(
        ({ questionId }) => questionId === normal.questionId,
      ),
    ).toMatchObject([
      {
        kind: 'resolve',
        previousAnswer: 0n,
        answer: 1n,
        evidenceUri: 'ipfs://initial',
      },
      { kind: 'unresolve', previousAnswer: 1n, answer: 0n },
      {
        kind: 'resolve',
        previousAnswer: 0n,
        answer: 2n,
        evidenceUri: 'ipfs://corrected',
      },
      {
        kind: 'emergency',
        previousAnswer: 2n,
        answer: 1n,
        evidenceUri: 'ipfs://emergency',
      },
      { kind: 'finalise', answer: 1n },
    ]);
    expect(
      state.resolutions.filter(
        ({ questionId }) => questionId === timeout.questionId,
      ),
    ).toMatchObject([{ kind: 'timeout', answer: 3n }]);
    const onChainDispute = await rpc.readContract({
      address: deployment.addresses.disputeRegistry,
      abi: ftDisputeRegistryAbi,
      functionName: 'getLatestDisputeAncillaryUpdate',
      args: [normal.questionId, fixture.trader],
    });
    expect(state.disputes).toMatchObject([
      {
        owner: fixture.trader.toLowerCase(),
        questionId: normal.questionId,
        blockTimestamp: onChainDispute.timestamp,
        answerProposed: onChainDispute.answerProposed,
        update: onChainDispute.data,
      },
    ]);

    const payout = async (blockNumber: bigint) =>
      rpc.readContract({
        ...collateralContract,
        functionName: 'balanceOf',
        args: [fixture.recipient],
        blockNumber,
      });
    const normalPayout =
      (await payout(fixture.claim.blockNumber)) -
      (await payout(fixture.claim.blockNumber - 1n));
    expect(normalPayout).toBeGreaterThan(0n);
    expect(state.claims).toMatchObject([
      {
        market: normal.address.toLowerCase(),
        claimant: fixture.trader.toLowerCase(),
        receiver: fixture.recipient.toLowerCase(),
        payout: normalPayout,
      },
      {
        market: zeroSupply.address.toLowerCase(),
        claimant: fixture.trader.toLowerCase(),
        receiver: fixture.recipient.toLowerCase(),
        payout: 0n,
      },
    ]);

    const poolBeforeZeroSupply = await rpc.readContract({
      ...marketContract(zeroSupply.address),
      functionName: 'totalMarketCap',
      blockNumber: fixture.zeroSupplyClaim.blockNumber - 1n,
    });
    expect(poolBeforeZeroSupply).toBeGreaterThan(0n);
    const exceptionalFlows = state.flows.filter(
      ({ kind }) => kind !== 'accounted',
    );
    expect(exceptionalFlows).toMatchObject([
      {
        kind: 'external',
        amount: fixture.externalAmount,
        txHash: fixture.externalIn.transactionHash,
      },
      {
        kind: 'skim',
        amount: fixture.externalAmount,
        txHash: fixture.skim.transactionHash,
      },
      {
        kind: 'zero-supply',
        amount: poolBeforeZeroSupply,
        txHash: fixture.zeroSupplyClaim.transactionHash,
      },
    ]);

    const badgeOwner = await rpc.readContract({
      address: deployment.addresses.badge,
      abi: kismetBadgeAbi,
      functionName: 'ownerOf',
      args: [1n],
    });
    expect(state.badges).toMatchObject([
      { tokenId: 1n, badgeType: 1n, recipient: badgeOwner.toLowerCase() },
    ]);
    expect(state.governance.map(({ eventName }) => eventName)).toEqual(
      expect.arrayContaining([
        'Upgraded',
        'AdminChanged',
        'RoleGranted',
        'OwnershipTransferred',
        'DefaultAdminTransferScheduled',
        'TradeLimitsSet',
        'IntegratorConfigSet',
        'SetTreasury',
        'RouterSet',
        'AdaptorSet',
        'SignerSet',
      ]),
    );
    for (const address of [
      deployment.addresses.controllerProxyAdmin,
      deployment.addresses.routerProxyAdmin,
    ]) {
      expect(state.governance).toContainEqual(
        expect.objectContaining({
          address: address.toLowerCase(),
          eventName: 'OwnershipTransferred',
        }),
      );
    }

    await indexer.advance(head);
    expect(await snapshot()).toEqual(state);
    await indexer.rebuild();
    expect(await snapshot()).toEqual(state);
  } finally {
    await close();
  }
}, 45_000);

it('运营服务在 Anvil 精确授权开市、即时判定并自动超时结算', async () => {
  const { db, rpc, indexer, close } = await openIndexer();
  try {
    const { deployment } = fixture;
    const { chainId, addresses, config } = deployment;
    const persistence = createDbTransactionSenderPersistence(db, chainId);
    const report = createAlertSink(db, { push: null });
    const sender = createOperationsSender(
      db,
      chainId,
      {
        ...persistence,
        sender: createTransactionSender({
          ...persistence,
          chainId,
          privateKey: fixture.hotWalletPrivateKey,
          rpcUrl: fixture.rpcUrl,
        }),
      },
      report,
    );
    const operationsOptions = {
      db,
      rpc,
      chainId,
      addresses,
      collateral: config.collateral,
      sender,
      report,
    };
    const ops = createMarketOperations(operationsOptions);
    const time = (await rpc.getBlock()).timestamp;
    const date = (offset: bigint) => new Date(Number(time + offset) * 1000);
    const bank = createQuestionBank({
      db,
      chainId,
      now: () => date(0n),
      withWalletLock: sender.withWalletLock,
      tick: () =>
        rpc.readContract({
          address: addresses.curve,
          abi: powerCurveAbi,
          functionName: 'tick',
        }),
      titleUsed: (hash) =>
        rpc.readContract({
          address: addresses.adaptor,
          abi: kismetAdaptorAbi,
          functionName: 'titleUsed',
          args: [hash],
        }),
    });
    const question = (title: string, maxSeedSpend: string) =>
      questionInputSchema.parse({
        chainTitle: title,
        title: { zh: title, en: title },
        outcomes: [
          { zh: '是', en: 'Yes' },
          { zh: '否', en: 'No' },
        ],
        category: 'test',
        opensAt: date(60n).toISOString(),
        closesAt: date(600n).toISOString(),
        evidenceRequirements: '公开来源',
        otSeed: fixture.seed.toString(),
        status: 'scheduled',
        maxSeedSpend,
      });
    const resolving = await bank.saveQuestion(
      sender.address,
      question('运营服务判定', '1000000000'),
    );
    const timingOut = await bank.saveQuestion(
      sender.address,
      question('运营服务超时', '1000000000'),
    );
    const insufficient = await bank.saveQuestion(
      sender.address,
      question('运营服务余额不足', '999999999999999'),
    );
    expect(await ops.runOpenMarkets()).toBe(2);
    expect(await ops.runOpenMarkets()).toBe(0);
    const resolveMarket = await bank.getQuestion(resolving.id);
    const timeoutMarket = await bank.getQuestion(timingOut.id);
    expect(resolveMarket).toMatchObject({
      status: 'opened',
      market: expect.stringMatching(/^0x/),
    });
    expect(timeoutMarket).toMatchObject({
      status: 'opened',
      questionId: expect.stringMatching(/^0x/),
    });
    expect(await bank.getQuestion(insufficient.id)).toMatchObject({
      status: 'scheduled',
    });
    expect(
      await db.select().from(alerts).where(eq(alerts.subject, insufficient.id)),
    ).toMatchObject([{ type: 'market-open-insufficient-balance' }]);
    expect(
      await db
        .select()
        .from(pendingTx)
        .where(eq(pendingTx.businessKey, `open:${insufficient.id}`)),
    ).toHaveLength(0);
    const approval = await persistence.store.findByBusinessKey(
      `approve:open:${resolving.id}`,
    );
    expect(approval?.status).toBe('confirmed');
    const allowances = parseEventLogs({
      abi: erc20Abi,
      eventName: 'Approval',
      logs: approval?.receipt?.logs ?? [],
    });
    expect(allowances.map((event) => event.args)).toContainEqual({
      owner: sender.address,
      spender: addresses.adaptor,
      value: 1_000_000_000n,
    });

    if (!resolveMarket?.questionId || !timeoutMarket?.questionId)
      throw new Error('测试市场未开市');
    const input = {
      action: 'resolve',
      questionId: resolveMarket.questionId,
      answer: 1n,
      evidenceUri: 'ipfs://evidence',
    } as const;
    await expect(ops.previewResolution(input)).rejects.toMatchObject({
      status: 409,
    });
    await fixture.moveTime(time + 600n);
    const { confirmation } = await ops.previewResolution(input);
    await expect(
      ops.submitResolution(
        sender.address,
        { ...input, answer: 2n },
        confirmation,
      ),
    ).rejects.toMatchObject({ status: 409 });
    const anvil = createTestClient({
      chain: foundry,
      mode: 'anvil',
      transport: http(fixture.rpcUrl),
    });
    let submitted: Awaited<ReturnType<typeof ops.submitResolution>>;
    await anvil.setAutomine(false);
    try {
      const latest = await rpc.getTransactionCount({ address: sender.address });
      const submission = ops.submitResolution(
        sender.address,
        input,
        confirmation,
      );
      await vi.waitFor(async () => {
        const pending = await rpc.getTransactionCount({
          address: sender.address,
          blockTag: 'pending',
        });
        expect(pending).toBe(latest + 1);
      });
      await delay(300);
      await anvil.mine({ blocks: 1 });
      submitted = await submission;
    } finally {
      await anvil.setAutomine(true);
    }
    expect(submitted).toMatchObject({
      status: 'confirmed',
      txHash: expect.stringMatching(/^0x/),
    });
    expect(
      BigInt(submitted.disputeWindowEndsAt!) - BigInt(submitted.resolvedAt!),
    ).toBe(BigInt(config.disputeWindow));
    expect(
      await ops.submitResolution(sender.address, input, confirmation),
    ).toEqual(submitted);
    expect(
      await db
        .select()
        .from(auditLog)
        .where(eq(auditLog.action, 'market.resolve')),
    ).toMatchObject([
      {
        actor: sender.address,
        txHash: submitted.txHash,
        params: {
          questionId: input.questionId,
          answer: '1',
          evidenceUri: input.evidenceUri,
          resolvedAt: submitted.resolvedAt,
          disputeWindowEndsAt: submitted.disputeWindowEndsAt,
        },
      },
    ]);

    await db
      .update(auditLog)
      .set({ txHash: null })
      .where(eq(auditLog.action, 'market.resolve'));
    await ops.reconcileResolutionAudits();
    expect(
      await db
        .select({ txHash: auditLog.txHash })
        .from(auditLog)
        .where(eq(auditLog.action, 'market.resolve')),
    ).toEqual([{ txHash: submitted.txHash }]);

    const correction = { ...input, answer: 2n };
    const correctionPreview = await ops.previewResolution(correction);
    const getBlock = rpc.getBlock;
    const temporarilyMissingBlock = vi
      .spyOn(rpc, 'getBlock')
      .mockImplementation((args) => {
        if (args?.blockHash)
          return Promise.reject(new Error('暂时读不到回执区块'));
        return getBlock(args);
      });
    try {
      const correcting = await ops.submitResolution(
        sender.address,
        correction,
        correctionPreview.confirmation,
      );
      expect(correcting).toMatchObject({
        status: 'pending',
        resolvedAt: null,
        disputeWindowEndsAt: null,
      });
      expect(correcting.txHash).toMatch(/^0x/);
    } finally {
      temporarilyMissingBlock.mockRestore();
    }
    await ops.reconcileResolutionAudits();
    expect(
      await ops.submitResolution(
        sender.address,
        correction,
        correctionPreview.confirmation,
      ),
    ).toMatchObject({
      status: 'confirmed',
      resolvedAt: expect.stringMatching(/^\d+$/),
      disputeWindowEndsAt: expect.stringMatching(/^\d+$/),
    });

    const boundedOps = createMarketOperations({
      ...operationsOptions,
      resolutionReceiptWaitMs: 25,
    });
    const revoke = {
      action: 'unresolve',
      questionId: input.questionId,
    } as const;
    const revokePreview = await boundedOps.previewResolution(revoke);
    await anvil.setAutomine(false);
    try {
      const pending = await boundedOps.submitResolution(
        sender.address,
        revoke,
        revokePreview.confirmation,
      );
      expect(pending).toMatchObject({
        status: 'pending',
        resolvedAt: null,
        disputeWindowEndsAt: null,
      });
      expect(pending.txHash).toMatch(/^0x/);
      await anvil.mine({ blocks: 1 });
    } finally {
      await anvil.setAutomine(true);
    }
    await sender.resumePending();
    await boundedOps.reconcileResolutionAudits();
    const [revoked] = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'market.unresolve'));
    expect(revoked.params).toMatchObject({
      resolvedAt: null,
      lastUnresolvedAt: expect.stringMatching(/^\d+$/),
      disputeWindowEndsAt: expect.stringMatching(/^\d+$/),
    });
    expect(
      BigInt(String(revoked.params.disputeWindowEndsAt)) -
        BigInt(String(revoked.params.lastUnresolvedAt)),
    ).toBe(BigInt(config.disputeWindow));

    await fixture.moveTime(time + 600n + 7n * 86_400n);
    await indexer.advance(await indexer.getHead());
    expect(await ops.runTimeoutSettlements()).toBe(2);
    const answer = await rpc.readContract({
      address: addresses.controller,
      abi: ftControllerV2Abi,
      functionName: 'getOutcomeAnswer',
      args: [timeoutMarket.questionId],
    });
    expect(answer).toBe(3n);
  } finally {
    await close();
  }
}, 50_000);

it('Anvil 库外 nonce 消耗在数据库留下终态及严重告警，后续运营发送继续', async () => {
  const { db, rpc, close } = await openIndexer();
  const { chainId } = fixture.deployment;
  const anvil = createTestClient({
    chain: foundry,
    mode: 'anvil',
    transport: http(fixture.rpcUrl),
  });
  try {
    const account = privateKeyToAccount(fixture.hotWalletPrivateKey);
    const report = createAlertSink(db, { push: null });
    const create = (confirmationMs: number) => {
      const persistence = createDbTransactionSenderPersistence(db, chainId);
      return createOperationsSender(
        db,
        chainId,
        {
          ...persistence,
          sender: createTransactionSender({
            ...persistence,
            chainId,
            privateKey: fixture.hotWalletPrivateKey,
            rpcUrl: fixture.rpcUrl,
            externalNonceConfirmationMs: confirmationMs,
            onExternalNonceSuperseded: reportExternalNonce(report),
          }),
        },
        report,
      );
    };
    const sender = create(60_000);
    await anvil.setAutomine(false);
    const original = await sender.send('external-original', {
      to: sender.address,
      value: 1n,
    });
    const outside = await account.signTransaction({
      to: sender.address,
      value: 2n,
      nonce: original.nonce,
      chainId,
      gas: 21_000n,
      maxFeePerGas: parseGwei('100'),
      maxPriorityFeePerGas: parseGwei('10'),
      type: 'eip1559',
    });
    await rpc.sendRawTransaction({ serializedTransaction: outside });
    await anvil.mine({ blocks: 1 });
    await expect(
      sender.send('external-next', { to: sender.address }),
    ).rejects.toMatchObject({ status: 409 });
    expect(await sender.get(original.businessKey)).toMatchObject({
      status: 'pending',
      externalNonceObservedAt: expect.any(Number),
    });
    await anvil.setAutomine(true);
    const restarted = create(0);
    const next = await restarted.send('external-next', { to: sender.address });
    expect(next).toMatchObject({
      status: 'confirmed',
      nonce: original.nonce + 1,
    });
    expect(await restarted.get(original.businessKey)).toMatchObject({
      status: 'superseded_external',
      attempts: original.attempts.map(({ hash, rawTransaction }) => ({
        hash,
        rawTransaction,
      })),
    });
    expect(
      await db
        .select()
        .from(alerts)
        .where(eq(alerts.type, 'transaction-nonce-superseded-external')),
    ).toMatchObject([
      {
        level: 'critical',
        details: {
          businessKey: original.businessKey,
          nonce: original.nonce,
          hashes: original.attempts.map(({ hash }) => hash),
        },
        count: 1,
      },
    ]);
  } finally {
    await anvil.setAutomine(true);
    await close();
  }
});

it('交易面板经同源 RPC 报价，与 PowerMath 和部署的 Router 逐单位匹配', async () => {
  const rpc = createPublicClient({ chain: foundry, transport: http(fixture.rpcUrl) });
  const proxy = createRpcHandler({ send: (input) => (rpc.request as EIP1193RequestFn)(input) });
  const originalFetch = globalThis.fetch;
  vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) =>
    String(input) === '/api/rpc'
      ? proxy(new Request('http://localhost/api/rpc', init))
      : originalFetch(input, init),
  );
  try {
    const market = {
      market: fixture.normal.address,
      curve: fixture.curve,
      collateral: fixture.deployment.config.collateral,
    };
    const router = {
      address: fixture.deployment.addresses.router,
      abi: kismetRouterAbi,
      account: fixture.trader,
    } as const;
    const tokenId = 1n;
    const budget = 10_000_000n;
    const blockNumber = fixture.buy.blockNumber - 1n;
    const [[, feeBps], feeRate] = await Promise.all([
      rpc.readContract({ ...router, blockNumber, functionName: 'integratorConfig' }),
      rpc.readContract({
        address: fixture.deployment.addresses.controller, abi: ftControllerV2Abi,
        blockNumber, functionName: 'getFeeRate', args: [market.market],
      }),
    ]);
    const curve = powerCurveParams(fixture.deployment.config.curveParams);
    const quote = await readTradeQuote(market, tokenId, 'buy', budget, { blockNumber, feeBps, tick: curve.tick });
    const expected = quoteBuyWithCollateral(curve, {
      supply: fixture.seed,
      feeRate,
    }, budget, feeBps);
    expect(quote).toMatchObject({
      ot: expected.otDelta,
      collateral: expected.totalCollateral,
      protocolFee: expected.collateralToTreasury,
      integratorFee: expected.integratorFee,
    });
    const checkBuy = (min: bigint) => rpc.simulateContract({
      ...router, blockNumber, functionName: 'buyWithCollateral',
      args: [market.market, fixture.trader, tokenId, budget, min, '0x', '0x'],
    });
    await expect(checkBuy(quote.ot)).resolves.toBeDefined();
    await expect(checkBuy(quote.ot + 1n)).rejects.toSatisfy((error: unknown) => tradeError(error) === 'slippage');
    await expect(rpc.simulateContract({
      ...router, blockNumber, functionName: 'buyWithCollateral',
      args: [market.market, fixture.trader, tokenId, 1_000_000n, 0n, '0x', '0x'],
    })).rejects.toSatisfy((error: unknown) => tradeError(error) === 'belowMinimum');

    const sellBlock = fixture.sell.blockNumber - 1n;
    const sell = await readTradeQuote(market, tokenId, 'sell', parseEther('3.005'), {
      blockNumber: sellBlock, feeBps, tick: curve.tick,
    });
    expect(sell.ot).toBe(parseEther('3'));
    const checkSell = (min: bigint) => rpc.simulateContract({
      ...router, blockNumber: sellBlock, functionName: 'sellExactOt',
      args: [market.market, fixture.trader, tokenId, sell.ot, min, '0x'],
    });
    await expect(checkSell(sell.collateral)).resolves.toBeDefined();
    await expect(checkSell(sell.collateral + 1n)).rejects.toSatisfy((error: unknown) => tradeError(error) === 'slippage');
  } finally {
    vi.unstubAllGlobals();
  }
}, 20_000);
