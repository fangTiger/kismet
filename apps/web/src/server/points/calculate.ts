import type { Address } from 'viem';
import { replayFifoHoldings, type HoldingMovement } from './holdings';
import {
  XP_MIN_HOLDING_SECONDS,
  XP_PAIR_SECONDS,
  XP_REFERRAL_WEEKS,
  XP_WEEK_SECONDS,
  tradeCollateral,
  type XpRules,
} from './rules';

export interface XpTrade {
  timestamp: bigint;
  market: Address;
  tokenId: bigint;
  user: Address;
  side: 'buy' | 'sell';
  otAmount: bigint;
  collateralAmount: bigint;
  protocolFee: bigint;
  integratorFee: bigint;
}

export interface XpScore {
  volume: bigint;
  holdingScore: bigint;
  blitzXp: bigint;
  xp: bigint;
  referralXp: bigint;
}

interface XpBlitzPosition {
  user: Address;
  close: bigint;
  status: 'pending' | 'settled' | 'refundable';
  stakes: readonly [bigint, bigint, bigint];
}

type ResultMap = Map<Address, Map<Address, bigint>>;

const min = (a: bigint, b: bigint) => (a < b ? a : b);

function addMarketScore(
  scores: ResultMap,
  address: Address,
  market: Address,
  score: bigint,
) {
  if (score === 0n) return;
  let byMarket = scores.get(address);
  if (!byMarket) {
    byMarket = new Map();
    scores.set(address, byMarket);
  }
  byMarket.set(market, (byMarket.get(market) ?? 0n) + score);
}

function volumeByMarket(
  trades: readonly XpTrade[],
  start: bigint,
  end: bigint,
  systemAddresses: ReadonlySet<Address>,
) {
  type Buy = { trade: XpTrade; remaining: bigint; value: bigint };
  const open = new Map<string, { buys: Buy[]; next: number }>();
  const scores: ResultMap = new Map();
  const recordUnpaired = ({ trade, value, remaining }: Buy) => {
    if (trade.timestamp < start || trade.timestamp >= end) return;
    const matchedValue =
      (value * (trade.otAmount - remaining)) / trade.otAmount;
    addMarketScore(scores, trade.user, trade.market, value - matchedValue);
  };

  for (const trade of trades) {
    const { timestamp, market, tokenId, user, otAmount, side } = trade;
    if (otAmount <= 0n || systemAddresses.has(user)) continue;
    const key = `${user}:${market}:${tokenId}`;
    let queue = open.get(key);
    if (!queue) {
      queue = { buys: [], next: 0 };
      open.set(key, queue);
    }
    const value = tradeCollateral(trade);
    if (side === 'buy') {
      queue.buys.push({ trade, remaining: otAmount, value });
      continue;
    }

    let remaining = otAmount;
    while (remaining > 0n && queue.next < queue.buys.length) {
      const buy = queue.buys[queue.next];
      if (timestamp - buy.trade.timestamp > XP_PAIR_SECONDS) {
        recordUnpaired(buy);
        queue.next++;
        continue;
      }
      const matched = min(buy.remaining, remaining);
      buy.remaining -= matched;
      remaining -= matched;
      if (buy.remaining === 0n) queue.next++;
    }
    recordUnpaired({ trade, value, remaining });
  }
  for (const { buys, next } of open.values()) {
    for (let index = next; index < buys.length; index++) {
      recordUnpaired(buys[index]);
    }
  }
  return scores;
}

function holdingByMarket(
  movements: readonly HoldingMovement[],
  finalizedMarkets: ReadonlyMap<Address, bigint>,
  systemAddresses: ReadonlySet<Address>,
) {
  const scores: ResultMap = new Map();
  const addScore = (
    { owner, market }: Pick<HoldingMovement, 'owner' | 'market'>,
    lot: { timestamp: bigint; cost: bigint },
    cutoff: bigint,
  ) => {
    const held = min(cutoff - lot.timestamp, XP_WEEK_SECONDS);
    if (held >= XP_MIN_HOLDING_SECONDS) {
      addMarketScore(
        scores,
        owner,
        market,
        (lot.cost * held) / XP_WEEK_SECONDS,
      );
    }
  };

  const positions = replayFifoHoldings(
    movements.filter(({ owner, market, timestamp }) => {
      const cutoff = finalizedMarkets.get(market);
      return (
        cutoff !== undefined &&
        timestamp < cutoff &&
        !systemAddresses.has(owner)
      );
    }),
    (position, lot, time) =>
      addScore(
        position,
        lot,
        min(time, finalizedMarkets.get(position.market)!),
      ),
  );
  for (const position of positions.values()) {
    for (let index = position.next; index < position.lots.length; index++) {
      addScore(
        position,
        position.lots[index],
        finalizedMarkets.get(position.market)!,
      );
    }
  }
  return scores;
}

function cappedTotal(
  amounts: ReadonlyMap<Address, bigint> | undefined,
  cap: bigint,
) {
  let total = 0n;
  for (const amount of amounts?.values() ?? []) total += min(amount, cap);
  return total;
}

export function calculateWeeklyPoints({
  start,
  trades,
  movements,
  finalizedMarkets,
  blitzPositions = [],
  systemAddresses,
  rules,
  referrals,
  firstQualifyingWeeks,
}: {
  start: bigint;
  trades: readonly XpTrade[];
  movements: readonly HoldingMovement[];
  finalizedMarkets: ReadonlyMap<Address, bigint>;
  blitzPositions?: readonly XpBlitzPosition[];
  systemAddresses: ReadonlySet<Address>;
  rules: XpRules;
  referrals: readonly { invitee: Address; inviter: Address }[];
  firstQualifyingWeeks: ReadonlyMap<Address, bigint>;
}) {
  const end = start + XP_WEEK_SECONDS;
  const volume = volumeByMarket(trades, start, end, systemAddresses);
  const holding = holdingByMarket(movements, finalizedMarkets, systemAddresses);
  const results = new Map<Address, XpScore>();
  const volumeCap = BigInt(rules.volumeCap);
  const holdingCap = BigInt(rules.holdingCap);
  const volumeWeight = BigInt(rules.volumeWeight);
  const holdingWeight = BigInt(rules.holdingWeight);
  const blitzCap = BigInt(rules.blitzCap ?? '0');
  const blitzWeight = BigInt(rules.blitzWeight ?? '0');
  const blitzAmounts = new Map<Address, bigint>();
  if (blitzCap > 0n && blitzWeight > 0n) {
    for (const { user, close, stakes, status } of blitzPositions) {
      if (
        status !== 'settled' ||
        close < start ||
        close >= end ||
        systemAddresses.has(user)
      )
        continue;
      const largest = stakes.reduce((max, stake) =>
        stake > max ? stake : max,
      );
      blitzAmounts.set(user, (blitzAmounts.get(user) ?? 0n) + largest);
    }
  }

  for (const user of new Set([
    ...volume.keys(),
    ...holding.keys(),
    ...blitzAmounts.keys(),
  ])) {
    const v = cappedTotal(volume.get(user), volumeCap);
    const h = cappedTotal(holding.get(user), holdingCap);
    const blitzXp =
      (min(blitzAmounts.get(user) ?? 0n, blitzCap) * blitzWeight) / 1_000_000n;
    results.set(user, {
      volume: v,
      holdingScore: h,
      blitzXp,
      xp: (v * volumeWeight + h * holdingWeight) / 1_000_000n + blitzXp,
      referralXp: 0n,
    });
  }

  const bps = BigInt(rules.referralBps);
  const referralCap = BigInt(rules.referralCap);
  for (const { invitee, inviter } of referrals) {
    if (systemAddresses.has(inviter) || systemAddresses.has(invitee)) continue;
    const first = firstQualifyingWeeks.get(invitee);
    if (
      first === undefined ||
      start <= first ||
      start > first + XP_REFERRAL_WEEKS * XP_WEEK_SECONDS
    )
      continue;
    const bonus = ((results.get(invitee)?.xp ?? 0n) * bps) / 10_000n;
    if (bonus === 0n) continue;
    const current = results.get(inviter) ?? {
      volume: 0n,
      holdingScore: 0n,
      blitzXp: 0n,
      xp: 0n,
      referralXp: 0n,
    };
    current.referralXp = min(current.referralXp + bonus, referralCap);
    results.set(inviter, current);
  }
  return results;
}
