import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getDeployment } from 'kismet-sdk';
import { and, eq } from 'drizzle-orm';
import { createUserWriteHandlers } from '../src/server/users/write-handlers';
import { createTestDb } from '../src/server/db/testing';
import * as schema from '../src/server/db/schema';
import { createCircleApi } from '../src/server/circle/api';
import { createCircleRoutes } from '../src/server/circle/routes';

const deployment = getDeployment('release');
const wallet = '0x0000000000000000000000000000000000000031';
const market = '0x0000000000000000000000000000000000000032';
const questionId = `0x${'01'.repeat(32)}` as const;
const transactionId = '12345678-1234-4321-8123-123456789abc';
const walletId = 'own-wallet';
const secrets = [
  'test-secret-api-key',
  'secret-user-token',
  'secret-encryption-key',
];
let initialized = false;
let observedWallet = walletId;
let expired = false;
let accountCookie: string;
let recoveryCode: string;
let userId: string;

const http = vi.fn<typeof fetch>(async (input, options) => {
  const path = new URL(String(input)).pathname;
  if (path.endsWith('/users')) {
    userId = JSON.parse(String(options?.body)).userId;
    return Response.json({ data: { id: userId } });
  }
  if (path.endsWith('/users/token'))
    return Response.json({
      data: { userToken: secrets[1], encryptionKey: secrets[2] },
    });
  if (path.endsWith('/initialize') && initialized)
    return Response.json(
      { code: 155106, message: secrets.join(' ') },
      { status: 400 },
    );
  if (path.endsWith('/wallets'))
    return Response.json({
      data: {
        wallets: [
          {
            id: walletId,
            address: wallet,
            blockchain: 'ARC-TESTNET',
            accountType: 'EOA',
          },
        ],
      },
    });
  if (path.endsWith('/transactions'))
    return Response.json({ data: { transactions: [] } });
  if (path.endsWith(transactionId))
    return Response.json({
      data: {
        transaction: {
          walletId: observedWallet,
          state: 'COMPLETE',
          txHash: `0x${'32'.repeat(32)}`,
        },
      },
    });
  if (path.includes('/user/challenges/'))
    return Response.json({
      data: { challenge: { status: expired ? 'EXPIRED' : 'PENDING' } },
    });
  const id = path.endsWith('/contractExecution')
    ? JSON.parse(String(options?.body)).idempotencyKey
    : 'test-challenge';
  return Response.json({ data: { challengeId: id } });
});

let database: Awaited<ReturnType<typeof createTestDb>>;
let routes: ReturnType<typeof createCircleRoutes>;
let levelRoutes: typeof routes;

function request(body?: unknown, cookie?: string, headers?: HeadersInit) {
  const all = new Headers(headers);
  if (cookie) all.set('cookie', cookie);
  return new Request('https://kismet.example/api/circle', {
    method: body === undefined ? 'GET' : 'POST',
    headers: all,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const approval = {
  kind: 'approveCollateral',
  key: 'purchase-1/approval',
  account: wallet,
  market,
  tokenId: '1',
  amount: '1000000',
};

beforeAll(async () => {
  database = await createTestDb();
  await database.db.insert(schema.markets).values({
    chainId: deployment.chainId,
    market,
    questionId,
    curve: deployment.addresses.controller,
    collateral: deployment.config.collateral,
    timestampStart: 1n,
  });
  await database.db.insert(schema.outcomes).values({
    chainId: deployment.chainId,
    questionId,
    tokenId: 1n,
    name: 'yes',
  });
  const options = {
    deployment,
    circle: createCircleApi(secrets[0], http),
    readLimits: async () => ({
      minBuy: 1000n,
      maxBuy: 2000000n,
      maxPerMarket: 3000000n,
      cumulative: 0n,
    }),
    quoteBuy: async () => 1000000n,
    outcomeBalance: async () => 2000000n,
    estimate: async () => ({ gas: 21001n, baseFee: 21000000000n }),
  };
  routes = createCircleRoutes((task) => task(database.db), {
    ...options,
    feeStrategy: 'explicit',
  });
  levelRoutes = createCircleRoutes((task) => task(database.db), {
    ...options,
    feeStrategy: 'level',
  });
});

afterAll(async () => database?.close());

describe.sequential('Circle 路由与数据库集成', () => {
  it('创建和恢复独立设备会话，吊销当前令牌，恢复码仅展示一次', async () => {
    const missing = await routes.session(request({ create: false }));
    expect(missing.status).toBe(401);
    const created = await routes.session(request({}));
    expect(created.status).toBe(200);
    expect(created.headers.get('cache-control')).toBe('no-store');
    const setCookie = created.headers.get('set-cookie')!;
    expect(setCookie).toMatch(/HttpOnly; Secure; SameSite=Lax/);
    expect(setCookie).not.toContain(userId);
    expect(userId).toMatch(/^kismet_[a-z2-7]{26}$/);
    accountCookie = setCookie.split(';')[0];
    ({ recoveryCode } = await created.json());
    expect(recoveryCode).toMatch(/^(?:[A-Z2-7]{5}-){4}[A-Z2-7]{5,6}$/);
    const [account] = await database.db.select().from(schema.circleAccounts);
    expect(account.recoveryCodeHash).not.toContain(recoveryCode);
    expect(
      await (await routes.session(request({}, accountCookie))).json(),
    ).not.toHaveProperty('recoveryCode');
    const restored = await routes.recover(
      request({ recoveryCode: recoveryCode.toLowerCase() }),
    );
    expect(restored.status).toBe(200);
    const cookie = restored.headers.get('set-cookie')!.split(';')[0];
    expect(cookie).not.toBe(accountCookie);
    expect((await routes.logout(request({}, cookie))).status).toBe(200);
    expect(
      (await routes.session(request({ create: false }, cookie))).status,
    ).toBe(401);
    expect(
      (await routes.session(request({ create: false }, accountCookie))).status,
    ).toBe(200);
  });

  it('挑战复用 SDK 所用的短期凭据，设备证明防止替换令牌', async () => {
    const { userToken, binding } = await (
      await routes.session(request({}, accountCookie))
    ).json();
    expect(typeof binding).toBe('string');
    const before = http.mock.calls.length;
    const altered = await routes.initialize(
      request({}, accountCookie, {
        'x-kismet-circle-token': userToken + 'altered',
        'x-kismet-circle-binding': binding,
      }),
    );
    expect(altered.status).toBe(401);
    expect(http.mock.calls).toHaveLength(before);
    const verified = await routes.initialize(
      request({}, accountCookie, {
        'x-kismet-circle-token': userToken,
        'x-kismet-circle-binding': binding,
      }),
    );
    expect(verified.status).toBe(200);
    expect(http.mock.calls).toHaveLength(before + 1);
    expect(
      new Headers(http.mock.calls.at(-1)?.[1]?.headers).get('X-User-Token'),
    ).toBe(userToken);
  });

  it('初始化 UUID 稳定，155106 绑定当前 EOA 钱包', async () => {
    for (let i = 0; i < 2; i++) {
      const response = await routes.initialize(request({}, accountCookie));
      expect(await response.json()).toEqual({ challengeId: 'test-challenge' });
    }
    const calls = http.mock.calls.filter(([url]) =>
      String(url).endsWith('/initialize'),
    );
    expect(calls[0][1]?.body).toEqual(calls[1][1]?.body);
    expect(JSON.parse(String(calls[0][1]?.body))).toMatchObject({
      accountType: 'EOA',
      blockchains: ['ARC-TESTNET'],
    });
    initialized = true;
    expect(
      await (await routes.initialize(request({}, accountCookie))).json(),
    ).toEqual({ walletAddress: wallet });
  });

  it('只接受白名单意图、当前钱包、已索引市场和限额内授权', async () => {
    for (const intent of [
      { ...approval, kind: 'transfer' },
      { ...approval, callData: '0x1234' },
      { ...approval, contractAddress: market },
      { ...approval, receiver: market },
      { ...approval, account: market },
      { ...approval, market: wallet },
      { ...approval, amount: '2000001' },
      { ...approval, amount: 'NaN' },
      { ...approval, tokenId: '1e4' },
      { ...approval, tokenId: '2' },
    ]) {
      const response = await routes.contract(request(intent, accountCookie));
      expect([400, 403, 404]).toContain(response.status);
    }
    const calls = http.mock.calls.filter(([url]) =>
      String(url).endsWith('/contractExecution'),
    );
    expect(calls).toHaveLength(0);
  });

  it('相同意图复用挑战，参数冲突拒绝，明确过期才换挑战', async () => {
    const first = await (
      await routes.contract(request(approval, accountCookie))
    ).json();
    expect(first.challengeId).toMatch(/^[\da-f-]+$/);
    expect(
      await (await routes.contract(request(approval, accountCookie))).json(),
    ).toEqual(first);
    expect(
      (
        await routes.contract(
          request({ ...approval, amount: '1000001' }, accountCookie),
        )
      ).status,
    ).toBe(409);
    expect(
      await (
        await routes.contract(
          request(
            { ...approval, expiredChallengeId: first.challengeId },
            accountCookie,
          ),
        )
      ).json(),
    ).toEqual(first);
    expired = true;
    const renewed = await (
      await routes.contract(
        request(
          { ...approval, expiredChallengeId: first.challengeId },
          accountCookie,
        ),
      )
    ).json();
    expect(renewed.challengeId).not.toEqual(first.challengeId);
    const calls = http.mock.calls.filter(([url]) =>
      String(url).endsWith('/contractExecution'),
    );
    expect(calls).toHaveLength(2);
    expect(JSON.parse(String(calls[0][1]?.body))).toMatchObject({
      refId: approval.key,
      walletId,
      contractAddress: deployment.config.collateral.toLowerCase(),
      callData: expect.stringMatching(/^0x095ea7b3/),
      gasLimit: '25202',
      priorityFee: '1',
      maxFee: '42',
    });
  });

  it('feeLevel 只发送等级字段，不发送显式费用', async () => {
    expect(
      (
        await levelRoutes.contract(
          request({ ...approval, key: 'purchase-2/approval' }, accountCookie),
        )
      ).status,
    ).toBe(200);
    const calls = http.mock.calls.filter(([url]) =>
      String(url).endsWith('/contractExecution'),
    );
    const payload = JSON.parse(String(calls.at(-1)?.[1]?.body));
    expect(payload.feeLevel).toBe('MEDIUM');
    expect(payload).not.toHaveProperty('maxFee');
    expect(payload).not.toHaveProperty('priorityFee');
    expect(payload).not.toHaveProperty('gasLimit');
  });

  it('只为绑定会话钱包且未使用、未过期的服务端 nonce 创建签名挑战', async () => {
    const user = createUserWriteHandlers((task) => task(database.db), {
      chainId: deployment.chainId,
      controller:
        deployment.addresses.controller.toLowerCase() as `0x${string}`,
      headBlock: async () => 2n,
      verifyMessage: async () => true,
      badgeClaim: async () => {
        throw new Error('未请求徽章');
      },
    });
    const issued = await user.nonce(
      request({ address: wallet, purpose: 'invite_code' }),
    );
    const { nonce, message } = await issued.json();
    expect(
      (await routes.signMessage(request({ nonce, message }, accountCookie)))
        .status,
    ).toBe(200);
    expect(
      (
        await routes.signMessage(
          request({ nonce, message: message + 'extra' }, accountCookie),
        )
      ).status,
    ).toBe(400);
    await database.db
      .update(schema.nonces)
      .set({ consumedAt: new Date() })
      .where(
        and(eq(schema.nonces.nonce, nonce), eq(schema.nonces.address, wallet)),
      );
    expect(
      (await routes.signMessage(request({ nonce, message }, accountCookie)))
        .status,
    ).toBe(400);
    const other = await user.nonce(
      request({ address: market, purpose: 'invite_code' }),
    );
    const { nonce: otherNonce, message: otherMessage } = await other.json();
    expect(
      (
        await routes.signMessage(
          request({ nonce: otherNonce, message: otherMessage }, accountCookie),
        )
      ).status,
    ).toBe(400);
    const stale = await user.nonce(
      request({ address: wallet, purpose: 'invite_code' }),
    );
    const { nonce: staleNonce, message: staleMessage } = await stale.json();
    await database.db
      .update(schema.nonces)
      .set({ expiresAt: new Date(0) })
      .where(eq(schema.nonces.nonce, staleNonce));
    expect(
      (
        await routes.signMessage(
          request({ nonce: staleNonce, message: staleMessage }, accountCookie),
        )
      ).status,
    ).toBe(400);
  });

  it('只暴露本人交易的状态字段', async () => {
    expect(
      (
        await routes.transaction(
          request(undefined, accountCookie),
          transactionId,
        )
      ).status,
    ).toBe(200);
    observedWallet = 'another-wallet';
    expect(
      (
        await routes.transaction(
          request(undefined, accountCookie),
          transactionId,
        )
      ).status,
    ).toBe(404);
  });

  it('地区拦截覆盖恢复与交易查询，按 IP 限制恢复码尝试', async () => {
    vi.stubEnv('TRUST_PROXY', 'true');
    try {
      const headers = { 'x-vercel-ip-country': 'US' };
      expect(
        (await routes.recover(request({ recoveryCode }, undefined, headers)))
          .status,
      ).toBe(451);
      expect(
        (
          await routes.transaction(
            request(undefined, accountCookie, headers),
            transactionId,
          )
        ).status,
      ).toBe(451);
      const source = {
        'x-real-ip': '127.0.0.2',
        'x-vercel-forwarded-for': '127.0.0.2',
      };
      for (let attempt = 0; attempt < 5; attempt++) {
        const response = await routes.recover(
          request(
            { recoveryCode: 'XXXXX-XXXXX-XXXXX-XXXXX-XXXXXX' },
            undefined,
            source,
          ),
        );
        expect(response.status).toBe(401);
      }
      expect(
        (await routes.recover(request({ recoveryCode }, undefined, source)))
          .status,
      ).toBe(429);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('为拒绝请求和恢复保留脱敏审计，日志不包含凭据', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const response = await routes.recover(
        request({ recoveryCode: 'AAAAA-AAAAA-AAAAA-AAAAA-AAAAAA' }),
      );
      expect(response.status).toBe(401);
      const audit = JSON.stringify(
        await database.db.select().from(schema.auditLog),
      );
      const logs = JSON.stringify(warning.mock.calls);
      expect(audit).toContain('circle.recover');
      for (const secret of [...secrets, recoveryCode, accountCookie]) {
        expect(audit).not.toContain(secret);
        expect(logs).not.toContain(secret);
      }
    } finally {
      warning.mockRestore();
    }
  });
});
