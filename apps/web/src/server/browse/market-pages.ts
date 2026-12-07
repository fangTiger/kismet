import { addressSchema } from 'kismet-api';
import { getDeploymentFromEnv } from 'kismet-sdk';
import { logServerError } from 'kismet-sdk/server';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { initialMarketQuery } from '../../lib/market-data';
import { ApiError } from '../api/http';
import { withReadSnapshot, type Database } from '../db/client';
import { getMarket, listMarkets, listTrades } from '../read/markets';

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

export function loadMarketList(now: Date) {
  return readPage('list', (db) =>
    listMarkets(db, getDeploymentFromEnv(), initialMarketQuery, now),
  );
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
