import { eq, sql } from 'drizzle-orm';
import {
  ftControllerV2Abi,
  ftDisputeRegistryAbi,
  ftMarketV2Abi,
  kismetAdaptorAbi,
  kismetBadgeAbi,
  kismetRouterAbi,
  powerCurveAbi,
} from 'kismet-sdk';
import {
  createPublicClient,
  erc20Abi,
  http,
  parseEventLogs,
  type Address,
  type Hash,
} from 'viem';
import { foundry } from 'viem/chains';
import { createTransactionSender } from 'kismet-sdk/server';
import { afterAll, beforeAll, expect, it } from 'vitest';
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
import { createOperationsSender } from '../src/server/operations/sender';
import { createMarketOperations } from '../src/server/operations/markets';
import {
  createQuestionBank,
  questionInputSchema,
} from '../src/server/operations/questions';
import { createAlertSink } from '../src/server/monitoring/alerts';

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
    const ops = createMarketOperations({
      db,
      rpc,
      chainId,
      addresses,
      collateral: config.collateral,
      sender,
      report,
    });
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
    const submitted = await ops.submitResolution(
      sender.address,
      input,
      confirmation,
    );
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

    await fixture.moveTime(time + 600n + 7n * 86_400n);
    await indexer.advance(await indexer.getHead());
    expect(await ops.runTimeoutSettlements()).toBe(1);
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
