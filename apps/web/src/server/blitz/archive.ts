import { eq, sql } from 'drizzle-orm';
import type { Hash } from 'viem';
import type { Database } from '../db/client';
import { blitzCandle, blitzRawResponse } from '../db/schema';
import type { EvidenceSource } from './evidence';
import { blitzMarkets, fetchBlitzPrices, type PriceOptions } from './prices';

async function archiveMarkets(
  db: Database,
  markets: typeof blitzMarkets,
  first: number,
  last: number,
  options: PriceOptions,
  transactional: boolean,
) {
  const batches = await Promise.all(
    markets.map((market) => fetchBlitzPrices(market, first, last, options)),
  );
  for (const batch of batches) {
    if (batch.length === 0) continue;
    const store = async (tx: Database) => {
      await tx
        .insert(blitzRawResponse)
        .values(batch)
        .onConflictDoNothing({ target: blitzRawResponse.rawKeccak });
      const { asset, source, rawKeccak, candles } = batch[batch.length - 1];
      if (!candles.length) return;
      await tx
        .insert(blitzCandle)
        .values(
          candles.map((candle) => ({
            ...candle,
            asset,
            source,
            rawKeccak,
            close: candle.close.toString(),
          })),
        )
        .onConflictDoUpdate({
          target: [
            blitzCandle.source,
            blitzCandle.asset,
            blitzCandle.candleTime,
          ],
          set: {
            close: sql`excluded.close`,
            rawKeccak: sql`excluded.raw_keccak`,
            submitted: true,
          },
          setWhere: sql`not ${blitzCandle.submitted} and excluded.submitted`,
        });
    };
    if (transactional) await db.transaction(store);
    else await store(db);
  }
  return batches.map((batch) => batch.at(-1)?.rawKeccak ?? null);
}

export async function recentBlitzArchive(
  db: Database,
  options: PriceOptions = {},
) {
  const now = options.now?.() ?? Math.floor(Date.now() / 1000);
  const last = Math.floor((now - 10) / 60) * 60;
  await archiveMarkets(db, blitzMarkets, last - 19 * 60, last, options, true);
}

/** 调用方已持有该边界的事务锁。 */
export async function archiveBoundary(
  db: Database,
  t: number,
  options: PriceOptions,
): Promise<EvidenceSource[]> {
  const candleTime = t - 60;
  const read = () =>
    db.select().from(blitzCandle).where(eq(blitzCandle.candleTime, candleTime));
  const existing = await read();
  const missing = blitzMarkets.filter(
    ({ source, asset }) =>
      !existing.some(
        (row) => row.source === source && row.asset === asset && row.submitted,
      ),
  );
  const attempts = await archiveMarkets(db, missing, t, t, options, false);
  const archived = missing.length ? await read() : existing;
  return blitzMarkets.map(({ asset, source }) => {
    const row = archived.find(
      (item) => item.asset === asset && item.source === source,
    );
    const attempt =
      attempts[
        missing.findIndex(
          (item) => item.asset === asset && item.source === source,
        )
      ];
    return {
      asset,
      source,
      candleTime,
      close: row?.submitted ? BigInt(row.close) : null,
      rawKeccak: row?.submitted
        ? row.rawKeccak
        : (attempt ?? row?.rawKeccak ?? null),
    };
  });
}

export async function readBlitzRaw(db: Database, hash: Hash) {
  const [row] = await db
    .select({ bytes: blitzRawResponse.rawBytes })
    .from(blitzRawResponse)
    .where(eq(blitzRawResponse.rawKeccak, hash));
  return row?.bytes;
}
