import { blitzEndpoints } from 'kismet-api';
import { createOpenApiDocument } from 'kismet-api/openapi';
import { blitzDeployment } from 'kismet-sdk';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createTestDb } from '../db/testing';
import { createBlitzHandlers } from './routes';

vi.setConfig({ testTimeout: 30_000 });
let database: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  database = await createTestDb();
}, 30_000);
afterAll(async () => {
  await database?.close();
});

const request = () =>
  new Request('http://localhost/api/blitz/snapshots/1796783520');
const t = '1796783520';
const pending = vi.fn(async () => ({
  status: 'pending' as const,
  retryAfter: 15,
}));
const useDb: typeof import('../db/client').withDb = async (fn) =>
  fn(database.db);

it('公开接口响应符合契约并注册 202、Retry-After 与原始响应媒体类型', async () => {
  const handlers = createBlitzHandlers({
    useDb,
    deployment: () => blitzDeployment,
    service: () => ({ getOrCreateSnapshot: pending }),
  });
  const response = await handlers.snapshot(request(), { t });
  expect(response.status).toBe(202);
  expect(response.headers.get('retry-after')).toBe('15');
  expect(
    blitzEndpoints.snapshot.responseByStatus[202].parse(await response.json()),
  ).toEqual({ status: 'pending' });
  const paths = createOpenApiDocument().paths;
  expect(
    paths?.['/api/blitz/snapshots/{t}']?.get?.responses?.['202'],
  ).toHaveProperty('headers.Retry-After');
  expect(
    paths?.['/api/blitz/evidence/{rawKeccak}']?.get?.responses?.['200'],
  ).toHaveProperty('content.text/plain');
});

it('非法边界返回 400，未配置返回 503，按 IP 限流返回 429', async () => {
  const handlers = createBlitzHandlers({
    useDb,
    deployment: () => undefined,
    limit: 1,
    now: () => new Date(60_000),
  });
  expect((await handlers.snapshot(request(), { t: '1796783521' })).status).toBe(
    400,
  );
  expect((await handlers.snapshot(request(), { t })).status).toBe(503);
  const result = await handlers.snapshot(request(), { t });
  expect(result.status).toBe(429);
  expect(result.headers.get('retry-after')).toBe('1');
});

it('原始证据 API 逐字节返回内容并拒绝错误或未知哈希', async () => {
  const { db } = database;
  const { blitzRawResponse } = await import('../db/schema');
  const { keccak256 } = await import('viem');
  const rawBytes = Buffer.from([0xef, 0xbb, 0xbf, 0xff, 0x0d, 0x0a]);
  const rawKeccak = keccak256(rawBytes);
  await db.insert(blitzRawResponse).values({
    rawKeccak,
    source: 'coinbase',
    pair: 'BTC-USD',
    requestUrl: 'https://api.exchange.coinbase.com/products/BTC-USD/candles',
    fetchedAt: new Date(),
    httpStatus: 200,
    contentType: 'application/json',
    rawBytes,
  });
  const handlers = createBlitzHandlers({ useDb });
  const result = await handlers.evidence(request(), { rawKeccak });
  expect(result.status).toBe(200);
  expect(Buffer.from(await result.arrayBuffer())).toEqual(rawBytes);
  expect(
    (await handlers.evidence(request(), { rawKeccak: 'bad' })).status,
  ).toBe(400);
  expect(
    (
      await handlers.evidence(request(), {
        rawKeccak: keccak256(new Uint8Array()),
      })
    ).status,
  ).toBe(404);
});

it('公开快照通过响应契约校验且保留证据文本', async () => {
  const evidence = '{"chainId":5042002,"kind":"snapshot"}';
  const { blitzDomain } = await import('kismet-sdk');
  const { keccak256, toHex } = await import('viem');
  const handler = createBlitzHandlers({
    useDb,
    deployment: () => blitzDeployment,
    service: () => ({
      getOrCreateSnapshot: async () => ({
        status: 'ready',
        bundle: {
          kind: 'snapshot',
          t: Number(t),
          evidence,
          evidenceHash: keccak256(toHex(evidence)),
          domain: blitzDomain(
            blitzDeployment.chainId,
            blitzDeployment.addresses.blitz,
          ),
          prices: ['100', '200', '300'],
          signatures: [
            {
              signer: blitzDeployment.config.initialSigner,
              signature: toHex(1n, { size: 65 }),
            },
          ],
        },
      }),
    }),
  });
  const response = await handler.snapshot(request(), { t });
  expect(response.status).toBe(200);
  expect(
    blitzEndpoints.snapshot.response.parse(await response.json()),
  ).toMatchObject({ evidence });
});
