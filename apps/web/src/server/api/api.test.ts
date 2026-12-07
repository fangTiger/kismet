import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { and, eq } from 'drizzle-orm';
import { adminEndpoints, receiptEndpoints } from 'kismet-api';
import { createOpenApiDocument } from 'kismet-api/openapi';
import { RpcRequestError, type Address } from 'viem';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { Database } from '../db/client';
import { indexCursor } from '../db/schema';
import { createTestDb } from '../db/testing';
import { contractJson } from './http';
import { MemoryTokenBucket } from './memory';
import { createReadHandler } from './read';
import { createRpcHandler } from './rpc';

const chainId = 5042002;
const controller = '0x0000000000000000000000000000000000000001';
const query = z.object({ minBlock: z.string().regex(/^\d+$/).optional() });
const response = z.object({ result: z.string() });
const endpoint = { path: '/test', method: 'get', query, response } as const;

describe('公共 API 基础设施', () => {
  let fixture: Awaited<ReturnType<typeof createTestDb>>;

  beforeAll(async () => {
    fixture = await createTestDb();
    await fixture.db.insert(indexCursor).values({
      chainId,
      controller,
      blockNumber: 123n,
      headBlock: 135n,
    });
  });

  afterAll(() => fixture.close());

  function readRoute(
    rateLimit = () => true,
    activeController: Address = controller,
  ) {
    const work = vi.fn(async ({ db }: { db: Database }) => {
      const [cursor] = await db
        .select()
        .from(indexCursor)
        .where(
          and(
            eq(indexCursor.chainId, chainId),
            eq(indexCursor.controller, controller),
          ),
        );
      return { result: String(cursor.blockNumber) };
    });
    const useDb = vi.fn();
    return {
      get: createReadHandler(endpoint, work, {
        withDb: (task) => {
          useDb();
          return task(fixture.db);
        },
        chainId: () => chainId,
        controller: () => activeController,
        rateLimit,
      }),
      work,
      useDb,
    };
  }

  it('在游标达到 minBlock 时绕过 CDN，否则返回当前水位', async () => {
    const { get, work } = readRoute();
    const stale = await get(new Request('https://api.test/test?minBlock=124'));
    expect(stale.status).toBe(409);
    expect(stale.headers.get('cache-control')).toBe('no-store');
    expect(await stale.json()).toMatchObject({
      error: 'index_behind',
      indexedBlock: '123',
    });
    expect(work).not.toHaveBeenCalled();

    const fresh = await get(new Request('https://api.test/test?minBlock=123'));
    expect(fresh.status).toBe(200);
    expect(fresh.headers.get('cache-control')).toBe('no-store');
    expect(await fresh.json()).toEqual({ result: '123' });
    const cached = await get(new Request('https://api.test/test'));
    expect(cached.headers.get('cache-control')).toMatch(
      /s-maxage=30, stale-while-revalidate=60/,
    );
  });

  it('拒绝使用同链另一套部署的游标满足 minBlock', async () => {
    const { get, work } = readRoute(
      () => true,
      '0x0000000000000000000000000000000000000002',
    );
    const result = await get(new Request('https://api.test/test?minBlock=123'));
    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({ indexedBlock: null });
    expect(work).not.toHaveBeenCalled();
  });

  it('限流或请求参数无效时不访问数据库', async () => {
    const request = new Request('https://api.test/test?minBlock=invalid');
    const throttled = readRoute(() => false);
    expect((await throttled.get(request)).status).toBe(429);
    expect(throttled.useDb).not.toHaveBeenCalled();

    const invalid = readRoute();
    expect((await invalid.get(request)).status).toBe(400);
    expect(invalid.useDb).not.toHaveBeenCalled();
  });

  it('令牌桶按来源隔离且只按时间补充', () => {
    let now = 0;
    const bucket = new MemoryTokenBucket({
      capacity: 2,
      refillPerSecond: 1,
      now: () => now,
    });
    expect([bucket.take('a'), bucket.take('a'), bucket.take('a')]).toEqual([
      true,
      true,
      false,
    ]);
    expect(bucket.take('b')).toBe(true);
    now = 1000;
    expect([bucket.take('a'), bucket.take('a')]).toEqual([true, false]);
  });
});

function rpcRequest(method: string, args: unknown[], id = 1) {
  return new Request('https://api.test/api/rpc', {
    method: 'POST',
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params: args }),
  });
}

describe('只读 RPC 代理', () => {
  it('拒绝白名单以外的方法、调用状态覆盖与超出预算的 gas', async () => {
    const send = vi.fn(async () => '0x1234');
    const post = createRpcHandler({ send, rateLimit: () => true });
    for (const request of [
      rpcRequest('eth_sendRawTransaction', ['0x1234']),
      rpcRequest('eth_call', [{ to: controller }, 'latest', {}]),
      rpcRequest('eth_call', [
        { to: controller, gas: '0x100000000' },
        'latest',
      ]),
    ]) {
      expect((await post(request)).status).toBe(400);
    }
    expect(send).not.toHaveBeenCalled();
  });

  it('为省略 gas 的 eth_call 应用默认上限，并使用相同的缓存键', async () => {
    const send = vi.fn(async () => '0x');
    const post = createRpcHandler({ send, rateLimit: () => true });
    await post(rpcRequest('eth_call', [{ to: controller }]));
    await post(
      rpcRequest('eth_call', [{ to: controller, gas: '0x989680' }, 'latest']),
    );
    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith({
      method: 'eth_call',
      params: [{ to: controller, gas: '0x989680' }, 'latest'],
    });
  });

  it('保留合约回滚数据和请求 id', async () => {
    const send = vi.fn(async () => {
      throw new RpcRequestError({
        body: { method: 'eth_call' },
        url: 'https://rpc.example.test',
        error: { code: 3, data: '0x12345678', message: 'execution reverted' },
      });
    });
    const post = createRpcHandler({ send, rateLimit: () => true });
    const result = await post(rpcRequest('eth_call', [{ to: controller }], 2));
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({
      id: 2,
      error: { code: 3, data: '0x12345678' },
    });
  });

  it('按方法与参数缓存，并在响应中保留各自的请求 id', async () => {
    let now = 0;
    const send = vi.fn(async () => '0x1234');
    const post = createRpcHandler({
      send,
      now: () => now,
      rateLimit: () => true,
    });
    const first = await post(rpcRequest('eth_blockNumber', []));
    const second = await post(rpcRequest('eth_blockNumber', [], 2));
    expect(await first.json()).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: '0x1234',
    });
    expect(await second.json()).toEqual({
      jsonrpc: '2.0',
      id: 2,
      result: '0x1234',
    });
    expect(send).toHaveBeenCalledTimes(1);
    now = 3000;
    await post(rpcRequest('eth_blockNumber', [], 3));
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('访问 RPC 之前限流，并且拒绝不符合契约的上游数据', async () => {
    const send = vi.fn(async () => ({ unexpected: true }));
    const throttled = createRpcHandler({ send, rateLimit: () => false });
    expect((await throttled(rpcRequest('eth_blockNumber', []))).status).toBe(
      429,
    );
    expect(send).not.toHaveBeenCalled();
    const post = createRpcHandler({ send, rateLimit: () => true });
    expect((await post(rpcRequest('eth_blockNumber', []))).status).toBe(503);
  });
});

describe('共享契约', () => {
  it('校验回执和后台响应的精确字段', () => {
    expect(() =>
      contractJson(receiptEndpoints.status.response, {
        status: 'indexed',
        blockNumber: 123,
      }),
    ).toThrow();
    expect(() => contractJson(adminEndpoints.session.response, {})).toThrow();
  });

  it('OpenAPI 覆盖每个已实现的 Route Handler 方法', async () => {
    const appDir = fileURLToPath(new URL('../../app/', import.meta.url));
    const paths = createOpenApiDocument().paths ?? {};
    const actual = [];
    for (const file of await readdir(join(appDir, 'api'), {
      recursive: true,
    })) {
      if (!file.endsWith('/route.ts')) continue;
      const filename = join(appDir, 'api', file);
      const path =
        '/' +
        relative(appDir, filename)
          .replace(/\/route\.ts$/, '')
          .replace(/\[([^\]]+)\]/g, '{$1}');
      const source = await readFile(filename, 'utf8');
      const methods = Array.from(
        source.matchAll(
          /export (?:async )?(?:function|const) (GET|POST|PUT|DELETE|PATCH)\b/g,
        ),
      );
      actual.push(
        ...methods.map(([, method]) => `${method.toLowerCase()} ${path}`),
      );
    }
    const documented = Object.entries(paths).flatMap(([path, methods]) =>
      Object.keys(methods ?? {}).map((method) => `${method} ${path}`),
    );
    expect(documented.sort()).toEqual(actual.sort());
  });

  it('为读、用户写、后台、回执和 RPC 生成 OpenAPI 文档', () => {
    expect(createOpenApiDocument().paths).toMatchObject({
      '/api/status': { get: expect.any(Object) },
      '/api/users/{address}/xp': { get: expect.any(Object) },
      '/api/user/invite/bind': { post: expect.any(Object) },
      '/api/admin/questions/{id}': {
        get: expect.any(Object),
        put: expect.any(Object),
        delete: expect.any(Object),
      },
      '/api/index/receipt': {
        post: {
          responses: {
            200: expect.any(Object),
            202: expect.any(Object),
            451: expect.any(Object),
          },
        },
      },
      '/api/rpc': { post: expect.any(Object) },
    });
  });
});
