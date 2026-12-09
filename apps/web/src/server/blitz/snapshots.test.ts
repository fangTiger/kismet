import { readFileSync } from 'node:fs';
import { blitzDeployment, snapshotTypedData } from 'kismet-sdk';
import { keccak256, recoverTypedDataAddress, toHex } from 'viem';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createTestDb } from '../db/testing';
import { blitzCandle, blitzPayload, blitzSignature } from '../db/schema/blitz';
import { recentBlitzArchive, readBlitzRaw } from './archive';
import { parseCandles } from './prices';
import { createSnapshotService, readBlitzSigner } from './snapshots';

vi.setConfig({ testTimeout: 30_000 });
let database: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  database = await createTestDb();
}, 30_000);
afterAll(async () => {
  await database?.close();
});

const key = toHex(1n, { size: 32 });
const otherKey = toHex(2n, { size: 32 });
const t = 1796783520;

function fixtureFetcher(input: RequestInfo | URL) {
  const url = new URL(String(input));
  const name = url.hostname.includes('coinbase')
    ? `cb-${url.pathname.split('/')[2].split('-')[0]}`
    : `kr-${url.searchParams.get('pair')}`;
  const raw = readFileSync(
    new URL(`../../../test/fixtures/blitz/${name}.json`, import.meta.url),
  );
  return Promise.resolve(new Response(raw));
}

it('拒绝与热钱包或徽章签名者共用私钥', () => {
  expect(() =>
    readBlitzSigner({
      BLITZ_SIGNER_PRIVATE_KEY: key,
      HOT_WALLET_PRIVATE_KEY: key,
    }),
  ).toThrow('独立');
  expect(() =>
    readBlitzSigner({
      BLITZ_SIGNER_PRIVATE_KEY: key,
      BADGE_SIGNER_PRIVATE_KEY: key,
    }),
  ).toThrow('独立');
});

it('并发只固定一次负载和签名，公开证据可从原始字节复算', async () => {
  const { db } = database;
  const now = () => t + 20;
  const account = readBlitzSigner({ BLITZ_SIGNER_PRIVATE_KEY: key })!;
  const service = createSnapshotService({
    db,
    deployment: blitzDeployment,
    account,
    now,
    fetcher: fixtureFetcher,
    authorize: async () => undefined,
  });
  const results = await Promise.all([
    service.getOrCreateSnapshot(t),
    service.getOrCreateSnapshot(t),
  ]);
  const result = await service.getOrCreateSnapshot(t);
  expect(result.status).toBe('ready');
  if (result.status !== 'ready' || result.bundle.kind !== 'snapshot')
    throw new Error('缺少有效负载');
  const { bundle } = result;
  expect(
    results
      .filter((entry) => entry.status === 'ready')
      .every((entry) => JSON.stringify(entry) === JSON.stringify(result)),
  ).toBe(true);
  expect(await db.select().from(blitzPayload)).toHaveLength(1);
  expect(await db.select().from(blitzSignature)).toHaveLength(1);
  expect(
    await recoverTypedDataAddress({
      ...snapshotTypedData(bundle.domain, {
        t: BigInt(t),
        prices: [
          BigInt(bundle.prices[0]),
          BigInt(bundle.prices[1]),
          BigInt(bundle.prices[2]),
        ],
        evidenceHash: bundle.evidenceHash,
      }),
      signature: bundle.signatures[0].signature,
    }),
  ).toBe(account.address);
  expect(keccak256(toHex(bundle.evidence))).toBe(bundle.evidenceHash);
  const evidence = JSON.parse(bundle.evidence);
  for (const { source, candleTime, close, rawKeccak } of evidence.sources) {
    const raw = await readBlitzRaw(db, rawKeccak);
    expect(keccak256(raw!)).toBe(rawKeccak);
    expect(
      parseCandles(source, raw!, now())
        .find((candle) => candle.candleTime === candleTime && candle.submitted)
        ?.close.toString(),
    ).toBe(close);
  }

  const readOnly = createSnapshotService({
    db,
    deployment: blitzDeployment,
    now: () => t + 24 * 3600,
  });
  expect(await readOnly.getOrCreateSnapshot(t)).toEqual(result);
  const rotated = createSnapshotService({
    db,
    deployment: blitzDeployment,
    account: readBlitzSigner({ BLITZ_SIGNER_PRIVATE_KEY: otherKey }),
    now,
    authorize: async () => undefined,
  });
  const interrupted = createSnapshotService({
    db,
    deployment: blitzDeployment,
    account: readBlitzSigner({ BLITZ_SIGNER_PRIVATE_KEY: otherKey }),
    now,
    authorize: async () => {
      throw new Error('RPC 暂时不可用');
    },
  });
  expect(await interrupted.getOrCreateSnapshot(t)).toEqual(result);
  expect(await rotated.getOrCreateSnapshot(t)).toMatchObject({
    status: 'ready',
    bundle: {
      evidenceHash: bundle.evidenceHash,
      signatures: expect.arrayContaining(bundle.signatures),
    },
  });
  expect(await db.select().from(blitzPayload)).toHaveLength(1);
  expect(await db.select().from(blitzSignature)).toHaveLength(2);
});

it('宽限内归档待定材料，宽限后固定作废且忽略迟到行情', async () => {
  const { db } = database;
  const boundary = t + 60;
  let now = boundary + 179;
  const service = createSnapshotService({
    db,
    deployment: blitzDeployment,
    account: readBlitzSigner({ BLITZ_SIGNER_PRIVATE_KEY: key }),
    authorize: async () => undefined,
    now: () => now,
    fetcher: fixtureFetcher,
  });
  expect(await service.getOrCreateSnapshot(boundary)).toMatchObject({
    status: 'pending',
  });
  expect(
    (await db.select().from(blitzPayload)).some((row) => row.t === boundary),
  ).toBe(false);
  now++;
  expect(await service.getOrCreateSnapshot(boundary)).toMatchObject({
    status: 'ready',
    bundle: { kind: 'void' },
  });
  expect(
    (await db.select().from(blitzPayload)).find((row) => row.t === boundary)
      ?.voidReason,
  ).toBe('missing-candle');
});

it('签名前拒绝隔离及不匹配的签名者', async () => {
  const { db } = database;
  const authorize = vi.fn().mockResolvedValue('quarantined');
  const report = vi.fn().mockResolvedValue(undefined);
  const service = createSnapshotService({
    db,
    deployment: blitzDeployment,
    now: () => t + 500,
    account: readBlitzSigner({ BLITZ_SIGNER_PRIVATE_KEY: key }),
    authorize,
    report,
    fetcher: async () => new Response('[]'),
  });
  const boundary = t + 180;
  expect(await service.getOrCreateSnapshot(boundary)).toMatchObject({
    status: 'unavailable',
  });
  expect(report).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'blitz-signer-quarantined' }),
  );
  const payload = (await db.select().from(blitzPayload)).find(
    (row) => row.t === boundary,
  );
  expect(payload).toBeDefined();
  expect(
    (await db.select().from(blitzSignature)).some(
      (row) => row.payloadId === payload!.id,
    ),
  ).toBe(false);
});

it('补录最近 20 分钟且已提交记录固定，未提交可替换', async () => {
  const { db } = database;
  await recentBlitzArchive(db, { now: () => t + 20, fetcher: fixtureFetcher });
  const before = (await db.select().from(blitzCandle)).find(
    (row) =>
      row.asset === 'BTC' &&
      row.source === 'coinbase' &&
      row.candleTime === t - 60,
  );
  expect(before).toMatchObject({ close: '4720541000000', submitted: true });
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('coinbase.com/products/BTC-USD'))
      return new Response(`[[${t - 60},1,2,1,9,5]]`);
    if (url.includes('pair=XBTUSD'))
      return new Response(
        `{"error":[],"result":{"last":${t},"BTCUSD":[[${t},"1","2","1","1.1","1","1",1]]}}`,
      );
    return fixtureFetcher(input);
  });
  await recentBlitzArchive(db, { now: () => t + 70, fetcher });
  const rows = await db.select().from(blitzCandle);
  expect(rows).toContainEqual(before);
  expect(
    rows.find(
      (row) =>
        row.candleTime === t && row.asset === 'BTC' && row.source === 'kraken',
    ),
  ).toMatchObject({ close: '110000000', submitted: true });
  expect(fetcher.mock.calls[0][0].toString()).toContain(
    `start=${t - 19 * 60}&end=${t}`,
  );
});
