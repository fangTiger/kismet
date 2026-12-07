import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { calMarginalPrice, powerCurveParams } from 'kismet-sdk';
import { zeroAddress, type Address, type Hash } from 'viem';
import type { DatabaseTransaction } from '../db/client';
import {
  badges,
  claims,
  curveSnapshots,
  disputes,
  governanceEvents,
  holdings,
  markets,
  outcomes,
  outcomeSupplies,
  pricePoints,
  questions,
  questionUpdates,
  resolutions,
  trades,
  usdcFlows,
} from '../db/schema';
import { matchAccountedTransfers, type MarketCash } from './cash-flows';
import {
  decodeAdaptor,
  decodeBadge,
  decodeCollateral,
  decodeController,
  decodeDispute,
  decodeMarket,
  decodeProxy,
  decodeRouter,
  eventReference,
  lower,
  type IndexDeployment,
  type RawEvent,
} from './events';

const controllerGovernance = new Set([
  'AdaptorSet',
  'RouterSet',
  'SetTreasury',
  'SetProtocolFeeRate',
  'SetProtocolFeeOverride',
  'CollateralWhitelist',
  'CurveWhitelist',
]);
const commonGovernance = new Set([
  'RoleGranted',
  'RoleRevoked',
  'RoleAdminChanged',
  'DefaultAdminTransferScheduled',
  'DefaultAdminTransferCanceled',
  'DefaultAdminDelayChangeScheduled',
  'DefaultAdminDelayChangeCanceled',
  'Initialized',
  'Upgraded',
  'AdminChanged',
  'OwnershipTransferred',
  'Paused',
  'Unpaused',
]);
const parameterGovernance = new Set([
  'TradeLimitsSet',
  'IntegratorConfigSet',
  'SignerSet',
]);

function jsonArgs(args: unknown): Record<string, unknown> {
  return JSON.parse(
    JSON.stringify(args ?? {}, (_, value: unknown) =>
      typeof value === 'bigint' ? value.toString() : value,
    ),
  ) as Record<string, unknown>;
}

type ControllerEvent = NonNullable<ReturnType<typeof decodeController>>;
type MarketEvent = NonNullable<ReturnType<typeof decodeMarket>>;
type AdaptorEvent = Extract<
  NonNullable<ReturnType<typeof decodeAdaptor>>,
  { eventName: 'Resolved' | 'EmergencyResolved' | 'TimeoutSettled' }
>;
type Resolution = { event: AdaptorEvent; previousAnswer: bigint };

export class Projector {
  private readonly chainId: number;
  private readonly controller: Address;
  private readonly marketCurves = new Map<Address, Address>();
  private readonly curves = new Map<
    Address,
    Pick<ReturnType<typeof powerCurveParams>, 'c1' | 'c2' | 'start'>
  >();
  private readonly routers = new Set<Address>();
  private treasury: Address;

  constructor(
    private readonly tx: DatabaseTransaction,
    private readonly deployment: IndexDeployment,
  ) {
    this.chainId = deployment.chainId;
    this.controller = lower(deployment.addresses.controller);
    this.treasury = lower(deployment.config.treasury);
    this.routers.add(lower(deployment.addresses.router));
    const address = deployment.addresses.curve;
    if (address)
      this.curves.set(
        lower(address),
        powerCurveParams(deployment.config.curveParams),
      );
  }

  async initialize() {
    const { tx, chainId } = this;
    const knownMarkets = await tx
      .select({ market: markets.market, curve: markets.curve })
      .from(markets)
      .where(eq(markets.chainId, chainId));
    for (const row of knownMarkets)
      this.marketCurves.set(row.market, row.curve);

    const knownCurves = await tx
      .select()
      .from(curveSnapshots)
      .where(eq(curveSnapshots.chainId, chainId));
    for (const row of knownCurves) this.curves.set(row.address, row);

    const changes = await tx
      .select({
        eventName: governanceEvents.eventName,
        args: governanceEvents.args,
      })
      .from(governanceEvents)
      .where(
        and(
          eq(governanceEvents.chainId, chainId),
          eq(governanceEvents.address, this.controller),
          inArray(governanceEvents.eventName, ['RouterSet', 'SetTreasury']),
        ),
      )
      .orderBy(
        desc(governanceEvents.blockNumber),
        desc(governanceEvents.transactionIndex),
        desc(governanceEvents.logIndex),
      );
    let foundTreasury = false;
    for (const row of changes) {
      if (row.eventName === 'SetTreasury' && !foundTreasury) {
        this.treasury = lower(row.args.market as Address);
        foundTreasury = true;
      }
      if (row.eventName === 'RouterSet')
        this.routers.add(lower(row.args.newRouter as Address));
    }
  }

  async apply(events: RawEvent[]) {
    let start = 0;
    while (start < events.length) {
      let end = start + 1;
      while (events[end]?.txHash === events[start].txHash) end++;
      await this.applyTransaction(events.slice(start, end));
      start = end;
    }
  }

  private async applyTransaction(events: RawEvent[]) {
    const { deployment, controller } = this;
    const addresses = deployment.addresses;
    const controllerEvents = new Map<number, ControllerEvent>();
    const marketEvents = new Map<number, MarketEvent>();
    const previousResolves = new Map<
      Hash,
      { index: number; previousAnswer: bigint; answer: bigint }
    >();
    const resolveDetails = new Map<number, Resolution>();
    const timeoutDetails = new Map<Hash, Resolution>();
    const cash = new Map<Address, MarketCash>();
    const getCash = (market: Address) => {
      let entry = cash.get(market);
      if (!entry) {
        entry = { actions: [], transfers: [] };
        cash.set(market, entry);
      }
      return entry;
    };

    // 同交易后续的 Adaptor 事件提供判定语义，资金转账与市场记账事件也可能交错。
    let treasury = this.treasury;
    for (const raw of events) {
      if (raw.address === controller) {
        const event = decodeController(raw);
        if (!event) continue;
        controllerEvents.set(raw.logIndex, event);
        if (event.eventName === 'CreateNewMarket') {
          this.marketCurves.set(
            lower(event.args.market),
            lower(event.args.curve),
          );
        }
        if (event.eventName === 'SetTreasury')
          treasury = lower(event.args.market);
        if (event.eventName === 'Resolve') {
          previousResolves.set(lower(event.args.questionId), {
            index: raw.logIndex,
            previousAnswer: event.args.answerPrev,
            answer: event.args.answerNext,
          });
        }
      }
      if (raw.address === lower(addresses.adaptor)) {
        const event = decodeAdaptor(raw);
        if (
          event?.eventName === 'Resolved' ||
          event?.eventName === 'EmergencyResolved' ||
          event?.eventName === 'TimeoutSettled'
        ) {
          const questionId = lower(event.args.questionId);
          const resolve = previousResolves.get(questionId);
          if (resolve && resolve.answer === event.args.answer) {
            const detail = { event, previousAnswer: resolve.previousAnswer };
            resolveDetails.set(resolve.index, detail);
            if (event.eventName === 'TimeoutSettled')
              timeoutDetails.set(questionId, detail);
            previousResolves.delete(questionId);
          }
        }
      }
      if (this.marketCurves.has(raw.address)) {
        const event = decodeMarket(raw);
        if (!event) continue;
        marketEvents.set(raw.logIndex, event);
        if (event.eventName === 'MintSwapV2') {
          getCash(raw.address).actions.push({
            kind: 'mint',
            index: raw.logIndex,
            treasury,
            args: event.args,
          });
        }
        if (event.eventName === 'RedeemSwapV2') {
          getCash(raw.address).actions.push({
            kind: 'redeem',
            index: raw.logIndex,
            treasury,
            args: event.args,
          });
        }
        if (event.eventName === 'ClaimPayout') {
          getCash(raw.address).actions.push({
            kind: 'claim',
            index: raw.logIndex,
            treasury,
            args: event.args,
          });
        }
      }
      if (raw.address === lower(deployment.config.collateral)) {
        const event = decodeCollateral(raw);
        if (!event) continue;
        const from = lower(event.args.from);
        const to = lower(event.args.to);
        const transfer = { raw, from, to, amount: event.args.value, treasury };
        if (raw.collateralFromMarket) getCash(from).transfers.push(transfer);
        if (to !== from && raw.collateralToMarket)
          getCash(to).transfers.push(transfer);
      }
    }

    const movements = new Map<
      number,
      {
        market: Address;
        kind: 'accounted' | 'external' | 'out';
        claim: boolean;
      }[]
    >();
    for (const [market, entry] of cash) {
      const accounted = matchAccountedTransfers(market, controller, entry);
      let previousTransfer = -1;
      for (const transfer of entry.transfers) {
        const index = transfer.raw.logIndex;
        const claim = entry.actions.some(
          (action) =>
            action.kind === 'claim' &&
            action.args.payout === 0n &&
            action.index > previousTransfer &&
            action.index < index,
        );
        const kind =
          accounted.has(index) || transfer.from === transfer.to
            ? 'accounted'
            : transfer.to === market
              ? 'external'
              : 'out';
        const matches = movements.get(index) ?? [];
        matches.push({ market, kind, claim });
        movements.set(index, matches);
        previousTransfer = index;
      }
    }

    const pending = new Map<string, { user: Address; amount: bigint }[]>();
    const burnedBy = new Map<string, Address>();
    for (const raw of events) {
      const event = controllerEvents.get(raw.logIndex);
      if (event) {
        await this.applyController(
          raw,
          event,
          resolveDetails.get(raw.logIndex),
          timeoutDetails,
        );
        continue;
      }
      const marketEvent = marketEvents.get(raw.logIndex);
      if (marketEvent) {
        const { address } = raw;
        if (marketEvent.eventName === 'Transfer') {
          const { sender, receiver, id, amount, caller } = marketEvent.args;
          const from = lower(sender);
          const to = lower(receiver);
          if (
            amount > 0n &&
            from !== zeroAddress &&
            this.routers.has(to) &&
            lower(caller) === to
          ) {
            const key = `${address}:${to}:${id}`;
            const transfers = pending.get(key) ?? [];
            transfers.push({ user: from, amount });
            pending.set(key, transfers);
          }
          if (amount > 0n && to === zeroAddress && this.routers.has(from)) {
            const key = `${address}:${from}:${id}`;
            const transfers = pending.get(key) ?? [];
            const match = transfers.findIndex(
              (transfer) => transfer.amount === amount,
            );
            burnedBy.delete(key);
            if (match >= 0)
              burnedBy.set(key, transfers.splice(match, 1)[0].user);
          }
        }
        await this.applyMarket(raw, marketEvent, burnedBy);
        continue;
      }
      if (raw.address === lower(deployment.config.collateral)) {
        const transfer = decodeCollateral(raw);
        if (!transfer) continue;
        for (const move of movements.get(raw.logIndex) ?? []) {
          const { market, claim } = move;
          const from = lower(transfer.args.from);
          const to = lower(transfer.args.to);
          const amount = transfer.args.value;
          let kind: typeof usdcFlows.$inferInsert.kind =
            move.kind === 'out' ? 'skim' : move.kind;
          if (
            move.kind === 'out' &&
            to === this.treasury &&
            amount > 0n &&
            raw.marketCall !== 'skim' &&
            (claim ||
              raw.marketCall === 'claim' ||
              raw.marketPoolAfter === 0n) &&
            (await this.isZeroSupply(market, amount))
          ) {
            kind = 'zero-supply';
            await this.changePool(market, -amount);
          }
          await this.tx
            .insert(usdcFlows)
            .values({ ...eventReference(raw), market, from, to, amount, kind });
        }
        continue;
      }
      await this.applyFixed(raw);
    }
  }

  private async applyController(
    raw: RawEvent,
    event: ControllerEvent,
    resolve: Resolution | undefined,
    timeouts: Map<Hash, Resolution>,
  ) {
    const { tx, chainId } = this;
    const { blockTimestamp } = raw;
    const questionFilter = (id: Hash) =>
      and(eq(questions.chainId, chainId), eq(questions.questionId, lower(id)));
    switch (event.eventName) {
      case 'CreateNewQuestionV2': {
        const {
          questionId: id,
          title,
          oracle,
          creator,
          imageUri,
          timestampEnd,
          outcomeNames,
          outcomeImageUris,
          ancillaryData,
        } = event.args;
        const questionId = lower(id);
        await tx.insert(questions).values({
          chainId,
          questionId,
          title,
          oracle: lower(oracle),
          creator: lower(creator),
          imageUri,
          timestampEnd,
          ancillaryData,
        });
        if (outcomeNames.length > 0) {
          await tx.insert(outcomes).values(
            outcomeNames.map((name, index) => ({
              chainId,
              questionId,
              tokenId: 1n << BigInt(index),
              name,
              imageUri: outcomeImageUris[index] ?? '',
            })),
          );
        }
        break;
      }
      case 'CreateNewMarket': {
        const {
          market,
          questionId,
          collateral,
          parentTokenId,
          curve,
          timestampStart,
        } = event.args;
        await tx.insert(markets).values({
          chainId,
          market: lower(market),
          questionId: lower(questionId),
          collateral: lower(collateral),
          parentTokenId,
          curve: lower(curve),
          timestampStart,
        });
        break;
      }
      case 'AddOutcome': {
        const { questionId, name, indexOutcomeFromZero } = event.args;
        await tx
          .insert(outcomes)
          .values({
            chainId,
            questionId: lower(questionId),
            name,
            tokenId: 1n << indexOutcomeFromZero,
          })
          .onConflictDoUpdate({
            target: [outcomes.chainId, outcomes.questionId, outcomes.tokenId],
            set: { name },
          });
        break;
      }
      case 'ModifyEnd':
        await tx
          .update(questions)
          .set({ timestampEnd: event.args.timestampNext })
          .where(questionFilter(event.args.questionId));
        await this.saveQuestionUpdate(raw, event);
        break;
      case 'QuestionImageUpdated':
        await tx
          .update(questions)
          .set({ imageUri: event.args.imageUri })
          .where(questionFilter(event.args.questionId));
        await this.saveQuestionUpdate(raw, event);
        break;
      case 'OutcomeImageUpdated':
        await tx
          .update(outcomes)
          .set({ imageUri: event.args.imageUri })
          .where(
            and(
              eq(outcomes.chainId, chainId),
              eq(outcomes.questionId, lower(event.args.questionId)),
              eq(outcomes.tokenId, 1n << event.args.indexOutcomeFromZero),
            ),
          );
        await this.saveQuestionUpdate(raw, event);
        break;
      case 'AncillaryDataUpdated':
        await this.saveQuestionUpdate(raw, event);
        break;
      case 'Resolve': {
        const { questionId, answerNext, answerPrev } = event.args;
        const unresolved = answerNext === 0n;
        const source = resolve?.event;
        await tx
          .update(questions)
          .set(
            unresolved
              ? {
                  answer: 0n,
                  status: 'unresolved',
                  resolvedAt: null,
                  lastUnresolvedAt: blockTimestamp,
                }
              : {
                  answer: answerNext,
                  status: 'resolved',
                  resolvedAt: blockTimestamp,
                },
          )
          .where(questionFilter(questionId));
        if (source?.eventName !== 'TimeoutSettled') {
          await tx.insert(resolutions).values({
            ...eventReference(raw),
            questionId: lower(questionId),
            previousAnswer: answerPrev,
            answer: answerNext,
            kind: unresolved
              ? 'unresolve'
              : source?.eventName === 'EmergencyResolved'
                ? 'emergency'
                : 'resolve',
            evidenceUri: source?.args.evidenceUri,
          });
        }
        break;
      }
      case 'Finalise': {
        const { answer, questionId: id } = event.args;
        const questionId = lower(id);
        const timeout = timeouts.get(questionId);
        const [previous] = await tx
          .select({ answer: questions.answer })
          .from(questions)
          .where(questionFilter(questionId));
        await tx
          .update(questions)
          .set({
            answer,
            status: timeout ? 'timeout' : 'finalised',
            finalisedAt: blockTimestamp,
          })
          .where(questionFilter(questionId));
        await tx.insert(resolutions).values({
          ...eventReference(raw),
          questionId,
          answer,
          previousAnswer: timeout?.previousAnswer ?? previous?.answer ?? 0n,
          kind: timeout ? 'timeout' : 'finalise',
        });
        break;
      }
      default:
        if (event.eventName === 'SetTreasury')
          this.treasury = lower(event.args.market);
        if (event.eventName === 'RouterSet')
          this.routers.add(lower(event.args.newRouter));
        if (
          controllerGovernance.has(event.eventName) ||
          commonGovernance.has(event.eventName)
        ) {
          await this.saveGovernance(raw, event);
        }
    }
  }

  private async saveQuestionUpdate(
    raw: RawEvent,
    {
      args,
      eventName,
    }: Extract<
      ControllerEvent,
      {
        eventName:
          | 'ModifyEnd'
          | 'QuestionImageUpdated'
          | 'OutcomeImageUpdated'
          | 'AncillaryDataUpdated';
      }
    >,
  ) {
    await this.tx.insert(questionUpdates).values({
      ...eventReference(raw),
      questionId: lower(args.questionId),
      eventName,
      args: jsonArgs(args),
    });
  }

  private marketFilter(market: Address) {
    return and(eq(markets.chainId, this.chainId), eq(markets.market, market));
  }

  private async isZeroSupply(market: Address, amount: bigint) {
    const [state] = await this.tx
      .select({
        pool: markets.totalMarketCap,
        answer: questions.answer,
        finalisedAt: questions.finalisedAt,
      })
      .from(markets)
      .innerJoin(
        questions,
        and(
          eq(questions.chainId, this.chainId),
          eq(questions.questionId, markets.questionId),
        ),
      )
      .where(this.marketFilter(market));
    if (
      !state ||
      state.finalisedAt === null ||
      state.answer === 0n ||
      state.pool !== amount
    )
      return false;
    const supplies = await this.tx
      .select({
        tokenId: outcomeSupplies.tokenId,
        supply: outcomeSupplies.supply,
      })
      .from(outcomeSupplies)
      .where(
        and(
          eq(outcomeSupplies.chainId, this.chainId),
          eq(outcomeSupplies.market, market),
        ),
      );
    return supplies.every(
      (row) => row.supply === 0n || (row.tokenId & state.answer) === 0n,
    );
  }

  private async changePool(market: Address, delta: bigint) {
    if (delta !== 0n) {
      await this.tx
        .update(markets)
        .set({ totalMarketCap: sql`${markets.totalMarketCap} + ${delta}` })
        .where(this.marketFilter(market));
    }
  }

  private async changeHolding(
    market: Address,
    tokenId: bigint,
    address: Address,
    amount: bigint,
  ) {
    const { tx, chainId } = this;
    await tx
      .insert(holdings)
      .values({ chainId, market, tokenId, address, amount })
      .onConflictDoUpdate({
        target: [
          holdings.chainId,
          holdings.market,
          holdings.tokenId,
          holdings.address,
        ],
        set: { amount: sql`${holdings.amount} + ${amount}` },
      });
  }

  private async applyMarket(
    raw: RawEvent,
    event: MarketEvent,
    burnedBy: Map<string, Address>,
  ) {
    const { tx, chainId } = this;
    const market = raw.address;
    switch (event.eventName) {
      case 'Transfer': {
        const { sender, receiver, id: tokenId, amount } = event.args;
        const from = lower(sender);
        const to = lower(receiver);
        if (amount === 0n || from === to) return;
        if (from !== zeroAddress)
          await this.changeHolding(market, tokenId, from, -amount);
        if (to !== zeroAddress)
          await this.changeHolding(market, tokenId, to, amount);
        const delta =
          from === zeroAddress ? amount : to === zeroAddress ? -amount : 0n;
        if (delta !== 0n) {
          await tx
            .insert(outcomeSupplies)
            .values({ chainId, market, tokenId, supply: delta })
            .onConflictDoUpdate({
              target: [
                outcomeSupplies.chainId,
                outcomeSupplies.market,
                outcomeSupplies.tokenId,
              ],
              set: { supply: sql`${outcomeSupplies.supply} + ${delta}` },
            });
        }
        break;
      }
      case 'MintSwapV2':
        await this.changePool(market, event.args.collateralToPool);
        await this.savePrice(raw, event.args.tokenId);
        break;
      case 'RedeemSwapV2':
        await this.changePool(market, -event.args.collateralFromPool);
        await this.savePrice(raw, event.args.tokenId);
        break;
      case 'ClaimPayout': {
        const { caller, receiver, tokenId, otBurned, payout } = event.args;
        const from = lower(caller);
        const key = `${market}:${from}:${tokenId}`;
        const claimant = this.routers.has(from) ? burnedBy.get(key) : from;
        if (!claimant)
          throw new Error('无法从同交易的 OT 转账中确定 Router 领奖人');
        burnedBy.delete(key);
        await tx.insert(claims).values({
          ...eventReference(raw),
          market,
          tokenId,
          claimant,
          receiver: lower(receiver),
          otBurned,
          payout,
        });
        await this.changePool(market, -payout);
        break;
      }
    }
  }

  private async savePrice(raw: RawEvent, tokenId: bigint) {
    const { tx, chainId } = this;
    const market = raw.address;
    const [row] = await tx
      .select({ supply: outcomeSupplies.supply })
      .from(outcomeSupplies)
      .where(
        and(
          eq(outcomeSupplies.chainId, chainId),
          eq(outcomeSupplies.market, market),
          eq(outcomeSupplies.tokenId, tokenId),
        ),
      );
    const supply = row?.supply ?? 0n;
    const curveAddress = this.marketCurves.get(market);
    const curve = curveAddress && this.curves.get(curveAddress);
    if (!curve) throw new Error('缺少市场曲线参数');
    const price = calMarginalPrice(
      { ...powerCurveParams(this.deployment.config.curveParams), ...curve },
      supply,
    );
    await tx
      .insert(pricePoints)
      .values({ ...eventReference(raw), market, tokenId, supply, price });
  }

  private async applyFixed(raw: RawEvent) {
    const { address } = raw;
    const { addresses } = this.deployment;
    if (this.routers.has(address)) {
      const event = decodeRouter(raw);
      if (
        event?.eventName === 'KismetBuy' ||
        event?.eventName === 'KismetSell'
      ) {
        const { market, tokenId, user, protocolFee, integratorFee } =
          event.args;
        const buy = event.eventName === 'KismetBuy';
        await this.tx.insert(trades).values({
          ...eventReference(raw),
          market: lower(market),
          tokenId,
          user: lower(user),
          protocolFee,
          integratorFee,
          side: buy ? 'buy' : 'sell',
          collateralAmount: buy ? event.args.paid : event.args.netProceeds,
          otAmount: buy ? event.args.otOut : event.args.otIn,
        });
      } else if (
        event &&
        (parameterGovernance.has(event.eventName) ||
          commonGovernance.has(event.eventName))
      ) {
        await this.saveGovernance(raw, event);
      }
      return;
    }
    if (address === lower(addresses.disputeRegistry)) {
      const event = decodeDispute(raw);
      if (event?.eventName === 'DisputeAncillaryDataUpdated') {
        const { questionId, owner, answerProposed, update } = event.args;
        await this.tx.insert(disputes).values({
          ...eventReference(raw),
          questionId: lower(questionId),
          owner: lower(owner),
          answerProposed,
          update,
        });
      }
      return;
    }
    if (address === lower(addresses.badge)) {
      const event = decodeBadge(raw);
      if (event?.eventName === 'BadgeClaimed') {
        const { recipient, badgeType, tokenId } = event.args;
        await this.tx.insert(badges).values({
          ...eventReference(raw),
          badge: address,
          recipient: lower(recipient),
          badgeType,
          tokenId,
        });
      } else if (
        event &&
        (parameterGovernance.has(event.eventName) ||
          commonGovernance.has(event.eventName))
      ) {
        await this.saveGovernance(raw, event);
      }
      return;
    }
    const event =
      address === lower(addresses.adaptor)
        ? decodeAdaptor(raw)
        : address === lower(addresses.controllerImplementation ?? '0x')
          ? decodeController(raw)
          : address === lower(addresses.routerImplementation ?? '0x')
            ? decodeRouter(raw)
            : decodeProxy(raw);
    if (event && commonGovernance.has(event.eventName))
      await this.saveGovernance(raw, event);
  }

  private async saveGovernance(
    raw: RawEvent,
    event: { eventName: string; args?: unknown },
  ) {
    await this.tx.insert(governanceEvents).values({
      ...eventReference(raw),
      address: raw.address,
      eventName: event.eventName,
      args: jsonArgs(event.args),
    });
  }
}

export async function clearProjections(
  tx: DatabaseTransaction,
  chainId: number,
) {
  await tx.delete(badges).where(eq(badges.chainId, chainId));
  await tx.delete(disputes).where(eq(disputes.chainId, chainId));
  await tx
    .delete(governanceEvents)
    .where(eq(governanceEvents.chainId, chainId));
  await tx.delete(usdcFlows).where(eq(usdcFlows.chainId, chainId));
  await tx.delete(claims).where(eq(claims.chainId, chainId));
  await tx.delete(trades).where(eq(trades.chainId, chainId));
  await tx.delete(pricePoints).where(eq(pricePoints.chainId, chainId));
  await tx.delete(holdings).where(eq(holdings.chainId, chainId));
  await tx.delete(outcomeSupplies).where(eq(outcomeSupplies.chainId, chainId));
  await tx.delete(markets).where(eq(markets.chainId, chainId));
  await tx.delete(outcomes).where(eq(outcomes.chainId, chainId));
  await tx.delete(resolutions).where(eq(resolutions.chainId, chainId));
  await tx.delete(questionUpdates).where(eq(questionUpdates.chainId, chainId));
  await tx.delete(questions).where(eq(questions.chainId, chainId));
}
