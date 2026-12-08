import { addressSchema } from 'kismet-api';
import { getDeploymentFromEnv } from 'kismet-sdk';
import { logServerError } from 'kismet-sdk/server';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import {
  initialHistory,
  initialMarketQuery,
  marketHistoryQuery,
  type MarketDetails,
} from '../../lib/market-data';
import { ApiError } from '../api/http';
import { withReadSnapshot, type Database } from '../db/client';
import {
  getMarket,
  getPriceHistory,
  listMarkets,
  listRelatedMarkets,
  listTrades,
} from '../read/markets';

async function readPage<T>(
  operation: string,
  load: (db: Database) => Promise<T>,
) {
  try {
    return await withReadSnapshot(load);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    logServerError('market-page', operation, error, { database: true });
    throw new Error('市场数据暂不可用');
  }
}

export function loadMarketList(now: Date, q?: string) {
  return readPage('list', async (db) => {
    const deployment = getDeploymentFromEnv();
    const [initial, featured] = await Promise.all([
      listMarkets(db, deployment, { ...initialMarketQuery, q }, now),
      listMarkets(
        db,
        deployment,
        { sort: 'hot', status: 'trading', limit: '1' },
        now,
      ),
    ]);
    return { initial, featured: featured.items[0] };
  });
}

export const loadMarketDetails = cache(async (market: string) => {
  const address = addressSchema.safeParse(market);
  if (!address.success) notFound();
  const deployment = getDeploymentFromEnv();
  const details = await readPage('detail', (db) =>
    getMarket(db, deployment, address.data),
  );
  return {
    details,
    lens: deployment.addresses.lens,
    tradeDeployment: {
      router: deployment.addresses.router,
      controller: deployment.addresses.controller,
      collateral: deployment.config.collateral,
    },
  };
});

export function loadMarketTrades(market: `0x${string}`) {
  const { chainId } = getDeploymentFromEnv();
  return readPage('recent-trades', (db) =>
    listTrades(db, chainId, { market }, { limit: '8' }),
  );
}

export async function loadMarketHistory(market: MarketDetails, now: number) {
  const { chainId } = getDeploymentFromEnv();
  const { granularity, range } = initialHistory;
  try {
    return await withReadSnapshot((db) =>
      Promise.all(
        market.outcomes.map(({ tokenId }) =>
          getPriceHistory(
            db,
            chainId,
            market.market,
            marketHistoryQuery(market, tokenId, granularity, range, now),
          ),
        ),
      ),
    );
  } catch (error) {
    logServerError('market-page', 'price-history', error, { database: true });
  }
}

export function loadRelatedMarkets(market: `0x${string}`) {
  const deployment = getDeploymentFromEnv();
  return readPage('related-markets', (db) =>
    listRelatedMarkets(db, deployment, market),
  );
}
