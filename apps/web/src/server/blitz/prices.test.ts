import { readFileSync } from 'node:fs';
import { keccak256, stringToHex } from 'viem';
import { describe, expect, it, vi } from 'vitest';
import { blitzDeployment } from 'kismet-sdk';
import {
  blitzMarkets,
  fetchBlitzPrices,
  parseCandles,
  scaleClose,
} from './prices';
import { buildEvidence } from './evidence';

const now = 1796783540;
const t = 1796783520;
const candleTime = t - 60;

function fixture(name: string) {
  return readFileSync(
    new URL(`../../../test/fixtures/blitz/${name}.json`, import.meta.url),
  );
}

describe('Blitz 分钟线', () => {
  it.each([
    ['BTC', 'XBTUSD', 4_720_541_000_000n, 4_720_380_000_000n],
    ['ETH', 'ETHUSD', undefined, undefined],
    ['SOL', 'SOLUSD', undefined, undefined],
  ] as const)(
    '按真实夹具解析 %s 双源收盘价',
    (asset, pair, cbClose, krClose) => {
      const coinbase = parseCandles('coinbase', fixture(`cb-${asset}`), now);
      const kraken = parseCandles('kraken', fixture(`kr-${pair}`), now);
      const cb = coinbase.find((item) => item.candleTime === candleTime);
      const kr = kraken.find((item) => item.candleTime === candleTime);
      expect(cb).toMatchObject({
        submitted: true,
        ...(cbClose ? { close: cbClose } : {}),
      });
      expect(kr).toMatchObject({
        submitted: true,
        ...(krClose ? { close: krClose } : {}),
      });
      expect(coinbase.find((item) => item.candleTime === t)?.submitted).toBe(
        false,
      );
      expect(kraken.find((item) => item.candleTime === t)?.submitted).toBe(
        false,
      );
    },
  );

  it('直接用 JSON 字面量截断到八位并支持指数表示', () => {
    expect(scaleClose('1234567890.123456789')).toBe(123456789012345678n);
    expect(scaleClose('4.720541e4')).toBe(4720541000000n);
    const raw = Buffer.from(`[[${candleTime},1,2,1,1234567890.123456789,5]]`);
    expect(parseCandles('coinbase', raw, now)[0].close).toBe(
      123456789012345678n,
    );
  });

  it.each([
    ['coinbase', `[[${candleTime},1,2,1,"123",5]]`],
    ['kraken', '{"error":[],"result":{"last":1796783460,"one":[],"two":[]}}'],
  ] as const)('拒绝异常 %s 响应', (source, raw) => {
    expect(() => parseCandles(source, Buffer.from(raw), now)).toThrow();
  });

  it('请求只覆盖符合 10 秒条件的 Coinbase 分钟，并归档限流响应', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('限流', { status: 429 }))
      .mockResolvedValueOnce(new Response(fixture('cb-BTC')));
    const market = blitzMarkets[0];
    expect(
      await fetchBlitzPrices(market, t, t, { fetcher, now: () => t + 9 }),
    ).toEqual([]);
    const responses = await fetchBlitzPrices(market, t, t, {
      fetcher,
      now: () => now,
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(String(fetcher.mock.calls[0][0])).toContain(
      `granularity=60&start=${candleTime}&end=${candleTime}`,
    );
    expect(responses.map((response) => response.httpStatus)).toEqual([
      429, 200,
    ]);
    expect(responses.map((response) => response.rawKeccak)).toEqual([
      keccak256(stringToHex('限流')),
      keccak256(fixture('cb-BTC')),
    ]);
  });
});

function inputs() {
  return blitzMarkets.map(({ asset, source }, index) => ({
    asset,
    source,
    candleTime,
    close: index % 2 === 0 ? 10000n : 10050n,
    rawKeccak: keccak256(stringToHex(String(index))),
  }));
}

describe('Blitz 证据', () => {
  it('偏差恰好 0.5% 时取两源均值并生成逐字节一致的证据', () => {
    const result = buildEvidence(blitzDeployment, t, now, inputs());
    expect(result?.kind).toBe('snapshot');
    expect(result?.prices).toEqual(['10025', '10025', '10025']);
    expect(result).toEqual(
      buildEvidence(blitzDeployment, t, now, inputs().reverse()),
    );
    expect(result?.evidenceHash).toBe(keccak256(stringToHex(result!.evidence)));
    expect(Object.keys(JSON.parse(result!.evidence))).toEqual([
      'chainId',
      'kind',
      'prices',
      'sources',
      't',
      'verifyingContract',
      'version',
    ]);
  });

  it('有资产超阈立即作废，即使另一资产缺一源', () => {
    const rows = inputs();
    rows[1].close += 1n;
    expect(
      buildEvidence(blitzDeployment, t, now, rows.slice(0, -1)),
    ).toMatchObject({ kind: 'void', voidReason: 'source-deviation' });
  });

  it('单源缺失在三分钟宽限内待定，宽限结束作废', () => {
    const rows = inputs().slice(1);
    expect(buildEvidence(blitzDeployment, t, t + 179, rows)).toBeUndefined();
    expect(buildEvidence(blitzDeployment, t, t + 180, rows)).toMatchObject({
      kind: 'void',
      voidReason: 'missing-candle',
    });
  });

  it('另一资产越界时，缺失来源仍享有三分钟宽限', () => {
    const rows = inputs().slice(1);
    rows[3].close = rows[4].close = 0n;
    expect(buildEvidence(blitzDeployment, t, t + 179, rows)).toBeUndefined();
    expect(buildEvidence(blitzDeployment, t, t + 180, rows)).toMatchObject({
      kind: 'void',
      voidReason: 'price-out-of-range',
    });
  });

  it.each([0n, 10n ** 18n + 1n])('拒绝越界价格 %s', (close) => {
    const rows = inputs();
    rows[4].close = rows[5].close = close;
    expect(buildEvidence(blitzDeployment, t, now, rows)).toMatchObject({
      kind: 'void',
      voidReason: 'price-out-of-range',
    });
  });
});
