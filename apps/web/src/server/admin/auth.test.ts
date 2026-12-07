import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { POST as nonceRoute } from '../../app/api/admin/auth/nonce/route';
import { mnemonicToAccount } from 'viem/accounts';
import { createSiweMessage, parseSiweMessage } from 'viem/siwe';
import type { Address } from 'viem';
import { auditLog, rateLimitCounters } from '../db/schema';
import { createTestDb } from '../db/testing';
import { createAdminAuth } from './auth';

const uri = 'https://ops.example.test/admin';
const origin = new URL(uri).origin;
const chainId = 5042002;
const words = 'test test test test test test test test test test test junk';
const owner = mnemonicToAccount(words);
const other = mnemonicToAccount(words, { addressIndex: 1 });

function request(path: string, body?: object, cookie?: string, from = origin) {
  const headers = new Headers({ Origin: from });
  if (cookie) headers.set('Cookie', cookie);
  if (body) headers.set('Content-Type', 'application/json');
  return new Request(`${origin}/api/admin/${path}`, {
    method: body ? 'POST' : 'GET',
    headers,
    ...(body && { body: JSON.stringify(body) }),
  });
}

describe('后台 SIWE 与会话', () => {
  let fixture: Awaited<ReturnType<typeof createTestDb>>;

  beforeAll(async () => {
    fixture = await createTestDb();
  });

  afterAll(async () => {
    await fixture.close();
  });

  function setup({
    allowlist = [owner.address],
    getCode = vi.fn(async () => undefined),
  }: {
    allowlist?: Address[];
    getCode?: (address: Address) => Promise<`0x${string}` | undefined>;
  } = {}) {
    let time = new Date('2026-12-07T10:00:00.000Z');
    const auth = createAdminAuth((task) => task(fixture.db), {
      uri,
      chainId,
      allowlist,
      getCode,
      now: () => time,
    });
    async function challenge() {
      const response = await auth.nonce(
        request('auth/nonce', { address: owner.address }),
      );
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        message: string;
        nonce: string;
      };
      return body.message;
    }
    async function login(message: string, account = owner) {
      const signature = await account.signMessage({ message });
      return auth.login(request('auth/login', { message, signature }));
    }
    const advance = (ms: number) => {
      time = new Date(time.getTime() + ms);
    };
    return { auth, challenge, login, advance };
  }

  it('拒绝未登录的后台写入，且不执行处理器', async () => {
    const { auth } = setup();
    const work = vi.fn(async () => Response.json({ accepted: true }));
    const response = await auth.protect(request('questions', {}), work);
    expect(response.status).toBe(401);
    expect(work).not.toHaveBeenCalled();
  });

  it('显式只读的后台接口可重试，写入处理器只执行一次', async () => {
    const { auth, challenge, login } = setup();
    const signedIn = await login(await challenge());
    const cookie = signedIn.headers.get('Set-Cookie')!.split(';')[0];
    const disconnect = Object.assign(new Error('连接中断'), { code: '08006' });
    const read = vi
      .fn()
      .mockRejectedValueOnce(disconnect)
      .mockResolvedValueOnce(Response.json({ ok: true }));
    const response = await auth.protect(
      request('questions', undefined, cookie),
      read,
      { readOnly: true },
    );
    expect(response.status).toBe(200);
    expect(read).toHaveBeenCalledTimes(2);

    const write = vi.fn().mockRejectedValue(disconnect);
    expect(
      (await auth.protect(request('questions', {}, cookie), write)).status,
    ).toBe(503);
    expect(write).toHaveBeenCalledOnce();
  });

  it.each(['nonce', 'login'] as const)(
    '按 IP 在数据库计数，SIWE %s 超限时在解析前返回 429',
    async (endpoint) => {
      vi.stubEnv('VERCEL', '1');
      try {
        const { auth } = setup();
        function attempt(ip: string) {
          const req = request(`auth/${endpoint}`, {});
          req.headers.set('x-vercel-forwarded-for', ip);
          return auth[endpoint](req);
        }
        for (let i = 0; i < 30; i++) {
          expect((await attempt('192.0.2.1')).status).toBe(400);
        }
        expect((await attempt('192.0.2.1')).status).toBe(429);
        expect((await attempt('192.0.2.2')).status).toBe(400);
        expect(await fixture.db.select().from(rateLimitCounters)).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              scope: `admin:${chainId}:${endpoint}:ip`,
              subject: '192.0.2.1',
              count: 30,
            }),
          ]),
        );
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it('拒绝非白名单地址申请挑战或使用已签发会话', async () => {
    const { auth, challenge, login } = setup();
    const denied = await auth.nonce(
      request('auth/nonce', { address: other.address }),
    );
    expect(denied.status).toBe(403);
    const loginResponse = await login(await challenge());
    const cookie = loginResponse.headers.get('Set-Cookie')!.split(';')[0];
    const withoutOwner = setup({ allowlist: [other.address] }).auth;
    const work = vi.fn(async () => Response.json({ accepted: true }));
    const response = await withoutOwner.protect(
      request('questions', {}, cookie),
      work,
    );
    expect(response.status).toBe(403);
    expect(work).not.toHaveBeenCalled();
  });

  it('签发安全 Cookie，并在注销后拒绝已发出的 Cookie', async () => {
    const { auth, challenge, login } = setup();
    const loginResponse = await login(await challenge());
    expect(loginResponse.status).toBe(200);
    const header = loginResponse.headers.get('Set-Cookie')!;
    expect(header).toMatch(/^__Host-kismet_admin=[0-9a-f]{64};/);
    expect(header).toContain('HttpOnly');
    expect(header).toContain('Secure');
    expect(header).toContain('SameSite=Strict');
    expect(header).toContain('Path=/');
    const cookie = header.split(';')[0];

    const response = await auth.protect(
      request('questions', {}, cookie),
      async ({ actor }) => Response.json({ actor }),
    );
    expect(await response.json()).toEqual({
      actor: owner.address.toLowerCase(),
    });
    const logout = await auth.logout(request('auth/logout', {}, cookie));
    expect(logout.headers.get('Set-Cookie')).toContain('Max-Age=0');
    expect(
      (
        await auth.protect(request('questions', {}, cookie), async () =>
          Response.json({}),
        )
      ).status,
    ).toBe(401);

    const rows = await fixture.db.select().from(auditLog);
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          actor: owner.address.toLowerCase(),
          action: 'admin.login',
        }),
        expect.objectContaining({
          actor: owner.address.toLowerCase(),
          action: 'admin.logout',
        }),
      ]),
    );
  });

  it('并发重放同一个 SIWE 签名只成功一次', async () => {
    const { challenge, login } = setup();
    const message = await challenge();
    const responses = await Promise.all([login(message), login(message)]);
    expect(responses.map((response) => response.status).sort()).toEqual([
      200, 401,
    ]);
  });

  it('拒绝签名地址不对应的报文，以及非 EOA 地址', async () => {
    const wrongSigner = setup();
    expect(
      (await wrongSigner.login(await wrongSigner.challenge(), other)).status,
    ).toBe(401);
    const contract = setup({ getCode: async () => '0x6000' });
    expect((await contract.login(await contract.challenge())).status).toBe(403);
  });

  it.each([
    { domain: 'different.example.test' },
    { scheme: 'http' },
    { uri: 'https://ops.example.test/other' },
    { chainId: 1 },
    { issuedAt: new Date('2026-12-07T10:01:00.000Z') },
    { expirationTime: new Date('2026-12-07T10:10:00.000Z') },
  ])('拒绝签名正确但上下文被更改的报文 %o', async (changed) => {
    const { challenge, login } = setup();
    const parsed = parseSiweMessage(await challenge());
    const message = createSiweMessage({
      ...parsed,
      address: parsed.address!,
      domain: parsed.domain!,
      version: parsed.version!,
      uri: parsed.uri!,
      nonce: parsed.nonce!,
      chainId: parsed.chainId!,
      ...changed,
    });
    expect((await login(message)).status).toBe(401);
  });

  it('拒绝过期 nonce 与过期会话', async () => {
    const { auth, challenge, login, advance } = setup();
    const old = await challenge();
    advance(6 * 60_000);
    expect((await login(old)).status).toBe(401);
    const accepted = await login(await challenge());
    const cookie = accepted.headers.get('Set-Cookie')!.split(';')[0];
    advance(9 * 60 * 60_000);
    const denied = await auth.protect(
      request('questions', {}, cookie),
      async () => Response.json({}),
    );
    expect(denied.status).toBe(401);
  });

  it('阻止携带有效 Cookie 的跨源写入', async () => {
    const { auth, challenge, login } = setup();
    const response = await login(await challenge());
    const cookie = response.headers.get('Set-Cookie')!.split(';')[0];
    const work = vi.fn(async () => Response.json({ accepted: true }));
    const denied = await auth.protect(
      request('questions', {}, cookie, 'https://another.example.test'),
      work,
    );
    expect(denied.status).toBe(403);
    expect(work).not.toHaveBeenCalled();
  });
});

describe('托管环境后台写入限制', () => {
  it.each([
    ['preview', 'feature/admin'],
    ['development', 'staging'],
  ])('拒绝 %s 环境的后台挑战签发', async (environment, branch) => {
    vi.stubEnv('VERCEL_ENV', environment);
    vi.stubEnv('VERCEL_GIT_COMMIT_REF', branch);
    vi.stubEnv('ADMIN_SIWE_URI', undefined);
    try {
      const response = await nonceRoute(
        request('auth/nonce', { address: owner.address }),
      );
      expect(response.status).toBe(403);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
