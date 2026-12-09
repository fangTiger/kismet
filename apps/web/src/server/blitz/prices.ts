import { setTimeout as delay } from 'node:timers/promises';
import { logServerError } from 'kismet-sdk/server';
import { keccak256, type Hash } from 'viem';

export const blitzAssets = ['BTC', 'ETH', 'SOL'] as const;
export type BlitzAsset = (typeof blitzAssets)[number];
export type BlitzSource = 'coinbase' | 'kraken';

const krakenPairs = { BTC: 'XBTUSD', ETH: 'ETHUSD', SOL: 'SOLUSD' };
export const blitzMarkets = blitzAssets.flatMap((asset) => [
  { asset, source: 'coinbase' as const, pair: `${asset}-USD` },
  { asset, source: 'kraken' as const, pair: krakenPairs[asset] },
]);
type Market = (typeof blitzMarkets)[number];
type Candle = { candleTime: number; close: bigint; submitted: boolean };
export type ArchivedResponse = Market & {
  requestUrl: string;
  fetchedAt: Date;
  httpStatus: number;
  contentType: string | null;
  rawKeccak: Hash;
  rawBytes: Buffer;
  candles: Candle[];
};

const invalid = () => new Error('Blitz 供应商响应结构无效');
const decimal = /^(-?)(\d{1,128})(?:\.(\d{1,128}))?(?:[eE]([+-]?\d{1,3}))?$/;

export function scaleClose(literal: string) {
  const match = decimal.exec(literal);
  if (!match) throw invalid();
  const [, sign, integer, fraction = '', exponent = '0'] = match;
  const digits = BigInt(integer + fraction);
  const shift = BigInt(exponent) + 8n - BigInt(fraction.length);
  const scaled = shift >= 0n ? digits * 10n ** shift : digits / 10n ** -shift;
  return sign ? -scaled : scaled;
}

function unix(value: unknown, minute = true) {
  if (typeof value !== 'number' && typeof value !== 'string') throw invalid();
  if (!/^\d+$/.test(String(value))) throw invalid();
  const timestamp = Number(value);
  if (!Number.isSafeInteger(timestamp) || (minute && timestamp % 60 !== 0))
    throw invalid();
  return timestamp;
}

const rawNumber = Symbol('JSON 数字');
type RawNumber = { [rawNumber]: string };

function numberSource(value: unknown): string {
  const literal = (value as RawNumber | null)?.[rawNumber];
  if (typeof literal !== 'string' || !decimal.test(literal)) throw invalid();
  return literal;
}

function candleRows(rows: unknown, parse: (row: unknown) => Candle): Candle[] {
  if (!Array.isArray(rows)) throw invalid();
  const candles = rows.map(parse);
  if (new Set(candles.map((row) => row.candleTime)).size !== candles.length)
    throw invalid();
  return candles;
}

export function parseCandles(
  source: BlitzSource,
  raw: Uint8Array,
  now: number,
) {
  const json = new TextDecoder('utf-8', { fatal: true }).decode(raw);
  if (source === 'coinbase') {
    const rows: unknown = JSON.parse(
      json,
      (_key, value, context?: { source: string }) => {
        if (typeof value !== 'number') return value;
        if (!context?.source) throw invalid();
        return { [rawNumber]: context.source };
      },
    );
    return candleRows(rows, (row) => {
      if (!Array.isArray(row) || row.length !== 6) throw invalid();
      const [time, , , , close] = row.map(numberSource);
      const candleTime = unix(time);
      return {
        candleTime,
        close: scaleClose(close),
        submitted: now >= candleTime + 70,
      };
    });
  }

  const body = JSON.parse(json);
  if (
    !Array.isArray(body?.error) ||
    body.error.length ||
    !body.result ||
    typeof body.result !== 'object' ||
    Array.isArray(body.result)
  )
    throw invalid();
  if (typeof body.result.last !== 'number') throw invalid();
  const last = unix(body.result.last, false);
  const pairs = Object.keys(body.result).filter((key) => key !== 'last');
  if (pairs.length !== 1) throw invalid();
  return candleRows(body.result[pairs[0]], (row) => {
    if (
      !Array.isArray(row) ||
      row.length !== 8 ||
      typeof row[0] !== 'number' ||
      !row
        .slice(1, 7)
        .every((item) => typeof item === 'string' && decimal.test(item)) ||
      typeof row[7] !== 'number'
    )
      throw invalid();
    unix(row[7], false);
    const candleTime = unix(row[0]);
    return {
      candleTime,
      close: scaleClose(row[4]),
      submitted: candleTime <= last,
    };
  });
}

export type PriceOptions = {
  fetcher?: typeof fetch;
  now?: () => number;
  deadline?: number;
};

export async function fetchBlitzPrices(
  market: Market,
  firstBoundary: number,
  lastBoundary: number,
  {
    fetcher = fetch,
    now = () => Math.floor(Date.now() / 1000),
    deadline = Infinity,
  }: PriceOptions = {},
): Promise<ArchivedResponse[]> {
  const start = firstBoundary - 60;
  // Coinbase 的结束参数也包含在结果中，只请求已经完整收盘的分钟。
  const end = Math.min(lastBoundary, Math.floor((now() - 10) / 60) * 60) - 60;
  if (end < start) return [];
  const requestUrl =
    market.source === 'coinbase'
      ? `https://api.exchange.coinbase.com/products/${market.pair}/candles?granularity=60&start=${start}&end=${end}`
      : `https://api.kraken.com/0/public/OHLC?pair=${market.pair}&interval=1&since=${start - 1}`;
  const responses: ArchivedResponse[] = [];
  for (let attempt = 0; attempt < 3 && Date.now() < deadline; attempt++) {
    try {
      const response = await fetcher(requestUrl, {
        signal: AbortSignal.timeout(
          Math.max(1, Math.min(2_500, deadline - Date.now())),
        ),
        cache: 'no-store',
        redirect: 'error',
      });
      const rawBytes = Buffer.from(await response.arrayBuffer());
      const record: ArchivedResponse = {
        ...market,
        requestUrl,
        fetchedAt: new Date(now() * 1000),
        httpStatus: response.status,
        contentType: response.headers.get('content-type'),
        rawKeccak: keccak256(rawBytes),
        rawBytes,
        candles: [],
      };
      responses.push(record);
      if (response.ok) {
        record.candles = parseCandles(market.source, rawBytes, now())
          .filter(({ candleTime }) => candleTime >= start && candleTime <= end)
          .sort((a, b) => a.candleTime - b.candleTime);
        break;
      }
      logServerError(
        'blitz',
        `price-${market.source}`,
        new Error('Blitz 供应商响应失败'),
        {
          level: 'warn',
          responseStatus: response.status,
        },
      );
      if (response.status !== 429 && response.status < 500) break;
    } catch (error) {
      logServerError('blitz', `price-${market.source}`, error, {
        level: 'warn',
      });
      break;
    }
    const backoff = 150 * 2 ** attempt;
    if (attempt === 2 || Date.now() + backoff >= deadline) break;
    await delay(backoff);
  }
  return responses;
}
