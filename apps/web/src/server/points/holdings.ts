import { and, asc, eq, inArray, lte, or, sql } from 'drizzle-orm';
import { ftMarketV2Abi } from 'kismet-sdk';
import { pad, toEventSelector, zeroAddress, type Address } from 'viem';
import type { Database } from '../db/client';
import { rawEvents, trades } from '../db/schema';
import { decodeMarket, lower } from '../indexer/events';
import { tradeCollateral } from './rules';

export interface HoldingMovement {
  owner: Address;
  market: Address;
  tokenId: bigint;
  timestamp: bigint;
  amount: bigint;
  cost: bigint;
}

interface Lot {
  timestamp: bigint;
  amount: bigint;
  cost: bigint;
}

interface Position {
  owner: Address;
  market: Address;
  tokenId: bigint;
  lots: Lot[];
  next: number;
}

export const holdingKey = (market: Address, tokenId: bigint) =>
  `${market.toLowerCase()}:${tokenId}`;

export function replayFifoHoldings(
  movements: Iterable<HoldingMovement>,
  closeLot?: (position: Position, lot: Lot, timestamp: bigint) => void,
) {
  const positions = new Map<string, Position>();
  for (const { owner, market, tokenId, timestamp, amount, cost } of movements) {
    const key = `${owner}:${holdingKey(market, tokenId)}`;
    let position = positions.get(key);
    if (!position) {
      position = { owner, market, tokenId, lots: [], next: 0 };
      positions.set(key, position);
    }
    if (amount > 0n) {
      position.lots.push({ timestamp, amount, cost });
      continue;
    }

    let remaining = -amount;
    while (remaining > 0n && position.next < position.lots.length) {
      const lot = position.lots[position.next];
      const consumed = remaining < lot.amount ? remaining : lot.amount;
      const consumedCost = (lot.cost * consumed) / lot.amount;
      closeLot?.(
        position,
        { ...lot, amount: consumed, cost: consumedCost },
        timestamp,
      );
      lot.amount -= consumed;
      lot.cost -= consumedCost;
      remaining -= consumed;
      if (lot.amount === 0n) position.next++;
    }
  }
  return positions;
}

const transferTopic = toEventSelector(
  ftMarketV2Abi.find(
    (item) => item.type === 'event' && item.name === 'Transfer',
  )!,
);

async function readTransfersAndBuys(
  db: Database,
  chainId: number,
  {
    address,
    marketAddresses,
    blockNumber,
  }: {
    address?: Address;
    marketAddresses?: readonly Address[];
    blockNumber?: bigint;
  },
) {
  if (marketAddresses?.length === 0) return [];
  const addressTopic = address ? pad(address, { size: 32 }) : undefined;
  const [transfers, buys] = await Promise.all([
    db
      .select()
      .from(rawEvents)
      .where(
        and(
          eq(rawEvents.chainId, chainId),
          sql`${rawEvents.topics}->>0 = ${transferTopic}`,
          marketAddresses
            ? inArray(rawEvents.address, marketAddresses)
            : undefined,
          blockNumber === undefined
            ? undefined
            : lte(rawEvents.blockNumber, blockNumber),
          addressTopic
            ? or(
                sql`${rawEvents.topics}->>1 = ${addressTopic}`,
                sql`${rawEvents.topics}->>2 = ${addressTopic}`,
              )
            : undefined,
        ),
      )
      .orderBy(
        asc(rawEvents.blockNumber),
        asc(rawEvents.transactionIndex),
        asc(rawEvents.logIndex),
      ),
    db
      .select({ trade: trades, router: rawEvents.address })
      .from(trades)
      .leftJoin(
        rawEvents,
        and(
          eq(rawEvents.chainId, trades.chainId),
          eq(rawEvents.txHash, trades.txHash),
          eq(rawEvents.logIndex, trades.logIndex),
        ),
      )
      .where(
        and(
          eq(trades.chainId, chainId),
          eq(trades.side, 'buy'),
          address ? eq(trades.user, address) : undefined,
          marketAddresses ? inArray(trades.market, marketAddresses) : undefined,
          blockNumber === undefined
            ? undefined
            : lte(trades.blockNumber, blockNumber),
        ),
      )
      .orderBy(
        asc(trades.blockNumber),
        asc(trades.transactionIndex),
        asc(trades.logIndex),
      ),
  ]);

  const decoded = transfers.flatMap((raw) => {
    const event = decodeMarket(raw);
    if (event?.eventName !== 'Transfer') return [];
    const { caller, sender, receiver, id, amount } = event.args;
    const from = lower(sender);
    const to = lower(receiver);
    return amount > 0n && from !== to
      ? [{ raw, from, to, caller: lower(caller), id, amount, cost: 0n }]
      : [];
  });

  // Router 买入事件位于铸币之后，使用同交易中对应的 OT 铸币作为批次起点。
  const mintKey = (
    txHash: string,
    market: Address,
    tokenId: bigint,
    owner: Address,
    quantity: bigint,
  ) => `${txHash}:${market}:${tokenId}:${owner}:${quantity}`;
  const mints = new Map<string, (typeof decoded)[number][]>();
  for (const transfer of decoded) {
    if (transfer.from !== zeroAddress) continue;
    const { raw, id, to, amount } = transfer;
    const key = mintKey(raw.txHash, raw.address, id, to, amount);
    const matches = mints.get(key) ?? [];
    matches.push(transfer);
    mints.set(key, matches);
  }
  for (const { trade, router } of buys) {
    const matches = mints.get(
      mintKey(
        trade.txHash,
        trade.market,
        trade.tokenId,
        trade.user,
        trade.otAmount,
      ),
    );
    if (!matches) continue;
    for (let index = matches.length - 1; index >= 0; index--) {
      const transfer = matches[index];
      if (
        transfer.raw.logIndex >= trade.logIndex ||
        (router && transfer.caller !== router)
      )
        continue;
      transfer.cost = tradeCollateral(trade);
      matches.splice(index, 1);
      break;
    }
  }

  return decoded.flatMap(({ raw, from, to, id, amount, cost }) => {
    const movement = {
      market: raw.address,
      tokenId: id,
      timestamp: raw.blockTimestamp,
    };
    const changes: HoldingMovement[] = [];
    if (from !== zeroAddress && (!address || address === from))
      changes.push({ ...movement, owner: from, amount: -amount, cost: 0n });
    if (to !== zeroAddress && (!address || address === to))
      changes.push({ ...movement, owner: to, amount, cost });
    return changes;
  });
}

export function readMarketHoldingMovements(
  db: Database,
  chainId: number,
  marketAddresses: readonly Address[],
  blockNumber: bigint,
) {
  return readTransfersAndBuys(db, chainId, { marketAddresses, blockNumber });
}

export async function readHoldingCosts(
  db: Database,
  chainId: number,
  address: Address,
) {
  const costs = new Map<string, bigint>();
  const positions = replayFifoHoldings(
    await readTransfersAndBuys(db, chainId, { address: lower(address) }),
  );
  for (const { market, tokenId, lots, next } of positions.values()) {
    if (next >= lots.length) continue;
    const cost = lots.slice(next).reduce((total, lot) => total + lot.cost, 0n);
    costs.set(holdingKey(market, tokenId), cost);
  }
  return costs;
}
