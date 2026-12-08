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
  sale?: { id: string; proceeds: bigint };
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
    addresses = address ? [address] : undefined,
    marketAddresses,
    blockNumber,
    forPnl = false,
  }: {
    address?: Address;
    addresses?: readonly Address[];
    forPnl?: boolean;
    marketAddresses?: readonly Address[];
    blockNumber?: bigint;
  },
) {
  if (marketAddresses?.length === 0 || addresses?.length === 0) return [];
  const owners = addresses && new Set(addresses);
  const addressTopics = addresses?.map((owner) => pad(owner, { size: 32 }));
  const [transfers, tradeRows] = await Promise.all([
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
          addressTopics
            ? or(
                inArray(sql<string>`${rawEvents.topics}->>1`, addressTopics),
                inArray(sql<string>`${rawEvents.topics}->>2`, addressTopics),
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
          forPnl ? undefined : eq(trades.side, 'buy'),
          addresses ? inArray(trades.user, addresses) : undefined,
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

  type Sale = NonNullable<HoldingMovement['sale']>;
  const decoded = transfers.flatMap((raw) => {
    const event = decodeMarket(raw);
    if (event?.eventName !== 'Transfer') return [];
    const { caller, sender, receiver, id, amount } = event.args;
    const from = lower(sender);
    const to = lower(receiver);
    return amount > 0n && from !== to
      ? [
          {
            raw,
            from,
            to,
            caller: lower(caller),
            id,
            amount,
            cost: 0n,
            sale: undefined as Sale | undefined,
          },
        ]
      : [];
  });

  // 成交在份额转移后记录，按同一交易、市场、结果、用户和数量定位转移。
  const keyFor = (
    tx: string,
    market: Address,
    tokenId: bigint,
    owner: Address,
    quantity: bigint,
  ) => `${tx}:${market}:${tokenId}:${owner}:${quantity}`;
  const mints = new Map<string, (typeof decoded)[number][]>();
  const spends = new Map<string, (typeof decoded)[number][]>();
  for (const transfer of decoded) {
    const { raw, from, to, id, amount } = transfer;
    const mint = from === zeroAddress;
    if (!mint && !forPnl) continue;
    const map = mint ? mints : spends;
    const key = keyFor(raw.txHash, raw.address, id, mint ? to : from, amount);
    const matches = map.get(key) ?? [];
    matches.push(transfer);
    map.set(key, matches);
  }
  for (const { trade, router } of tradeRows) {
    const map = trade.side === 'buy' ? mints : spends;
    const matches = map.get(
      keyFor(
        trade.txHash,
        trade.market,
        trade.tokenId,
        trade.user,
        trade.otAmount,
      ),
    );
    if (!matches) continue;
    for (let index = matches.length - 1; index >= 0; index--) {
      const transfer = matches[index]!;
      if (
        transfer.raw.logIndex >= trade.logIndex ||
        (router && transfer.caller !== router)
      )
        continue;
      if (trade.side === 'buy') {
        transfer.cost = forPnl
          ? trade.collateralAmount
          : tradeCollateral(trade);
      } else {
        if (router && transfer.to !== router && transfer.to !== zeroAddress)
          continue;
        transfer.sale = {
          id: tradeEventKey(trade),
          proceeds: trade.collateralAmount,
        };
      }
      matches.splice(index, 1);
      break;
    }
  }

  return decoded.flatMap(({ raw, from, to, id, amount, cost, sale }) => {
    const movement = {
      market: raw.address,
      tokenId: id,
      timestamp: raw.blockTimestamp,
    };
    const changes: HoldingMovement[] = [];
    if (from !== zeroAddress && (!owners || owners.has(from)))
      changes.push({
        ...movement,
        owner: from,
        amount: -amount,
        cost: 0n,
        sale,
      });
    if (to !== zeroAddress && (!owners || owners.has(to)))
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

export function tradeEventKey(trade: { txHash: string; logIndex: number }) {
  return `${trade.txHash}:${trade.logIndex}`;
}

export async function readPnlLedger(
  db: Database,
  chainId: number,
  addresses: readonly Address[],
  marketAddresses: readonly Address[],
  blockNumber?: bigint,
) {
  const movements = await readTransfersAndBuys(db, chainId, {
    addresses,
    marketAddresses,
    blockNumber,
    forPnl: true,
  });
  const positions = new Map<string, { amount: bigint; cost: bigint }>();
  const sales = new Map<string, { value: bigint; cost: bigint }>();
  for (const { owner, market, tokenId, amount, cost, sale } of movements) {
    const key = `${owner}:${holdingKey(market, tokenId)}`;
    const position = positions.get(key) ?? { amount: 0n, cost: 0n };
    if (amount > 0n) {
      position.amount += amount;
      position.cost += cost;
    } else if (position.amount > 0n) {
      const spent = -amount < position.amount ? -amount : position.amount;
      const basis = (position.cost * spent) / position.amount;
      position.amount -= spent;
      position.cost -= basis;
      if (sale && spent === -amount)
        sales.set(sale.id, { value: sale.proceeds - basis, cost: basis });
    }
    positions.set(key, position);
  }
  return { positions, sales };
}
