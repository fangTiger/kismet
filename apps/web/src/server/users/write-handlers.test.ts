import { describe, expect, it, vi } from 'vitest';
import {
  isAddressEqual,
  recoverMessageAddress,
  type Address,
  type Hash,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { getDeployment } from 'kismet-sdk';
import { createTestDb } from '../db/testing';
import {
  auditLog,
  indexCursor,
  invitations,
  nonces,
  rateLimitCounters,
  termsConsents,
  trades,
} from '../db/schema';
import { getInvites } from '../read/users';
import { createUserWriteHandlers } from './write-handlers';

// 全量并行运行时，PGlite 冷启动和迁移可能超过默认的 5 秒超时。
vi.setConfig({ testTimeout: 30_000 });

const deployment = getDeployment('release');
const alice = privateKeyToAccount(
  '0x0000000000000000000000000000000000000000000000000000000000000011',
);
const bob = privateKeyToAccount(
  '0x0000000000000000000000000000000000000000000000000000000000000022',
);
const now = new Date('2026-11-20T12:00:00Z');
const contentHash = `0x${'ab'.repeat(32)}` as Hash;
const otherHash = `0x${'cd'.repeat(32)}` as Hash;
const controller = deployment.addresses.controller.toLowerCase() as Address;
const terms = { purpose: 'terms_consent', version: 'v1', contentHash } as const;

function post(body: unknown, headers?: Record<string, string>) {
  return new Request('https://kismet.example/api/user', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

async function fixture({ ipLimit = 20, addressLimit = 10 } = {}) {
  const { db, close } = await createTestDb();
  let clock = now;
  let headBlock = 9020n;
  let officialTerms: { version?: string; contentHash?: string } = terms;
  const handlers = createUserWriteHandlers((task) => task(db), {
    chainId: deployment.chainId,
    controller,
    now: () => clock,
    currentTerms: () => officialTerms,
    headBlock: async () => headBlock,
    verifyMessage: async ({ address, message, signature }) =>
      isAddressEqual(
        address,
        await recoverMessageAddress({ message, signature }),
      ),
    badgeClaim: async () => ({
      badgeType: '1',
      expiry: '2000',
      signature: '0x01',
    }),
    restrictedCountries: ['US'],
    ipLimit,
    addressLimit,
  });
  async function setCursor(ageSeconds: number) {
    const blockTimestamp = BigInt(clock.getTime() / 1_000 - ageSeconds);
    await db
      .insert(indexCursor)
      .values({
        chainId: deployment.chainId,
        controller,
        blockNumber: 9000n,
        blockTimestamp,
        headBlock: 9010n,
        lastSuccessAt: clock,
      })
      .onConflictDoUpdate({
        target: indexCursor.chainId,
        set: { blockTimestamp, lastSuccessAt: clock },
      });
  }
  async function sign(
    account: typeof alice,
    challenge: Record<string, unknown>,
    signer = account,
  ) {
    const res = await handlers.nonce(
      post({ address: account.address, ...challenge }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const { nonce, message, chainId } = (await res.json()) as {
      message: string;
      nonce: string;
      chainId: number;
    };
    expect(message).toContain(account.address.toLowerCase());
    expect(message).toContain(String(deployment.chainId));
    const signature = await signer.signMessage({ message });
    return { nonce, address: account.address, chainId, signature };
  }
  async function inviteCode(account = alice) {
    const signed = await sign(account, { purpose: 'invite_code' });
    const res = await handlers.generateInviteCode(post(signed));
    expect(res.status).toBe(200);
    return ((await res.json()) as { code: string }).code;
  }
  return {
    db,
    close,
    handlers,
    setCursor,
    sign,
    inviteCode,
    moveTime: (ms: number) => {
      clock = new Date(now.getTime() + ms);
    },
    setHead: (height: bigint) => {
      headBlock = height;
    },
    setTerms: (version?: string, hash?: string) => {
      officialTerms = { version, contentHash: hash };
    },
  };
}

describe('用户写接口', () => {
  it('并发提交同一 nonce 时只消费一次，并将同意和审计记入同一事务', async () => {
    const f = await fixture();
    try {
      const signed = await f.sign(alice, terms);
      const body = { ...signed, version: terms.version, contentHash };
      const results = await Promise.all([
        f.handlers.acceptTerms(post(body)),
        f.handlers.acceptTerms(post(body)),
      ]);
      expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
      expect(await f.db.select().from(termsConsents)).toHaveLength(1);
      const audit = await f.db.select().from(auditLog);
      expect(audit.map((row) => row.action)).toEqual([
        'user.nonce',
        'user.terms_consent',
      ]);
    } finally {
      await f.close();
    }
  });

  it('拒绝不同签名人、链、用途以及过期的签名', async () => {
    const f = await fixture();
    try {
      const wrongSigner = await f.sign(alice, terms, bob);
      const wrongSignerBody = {
        ...wrongSigner,
        version: terms.version,
        contentHash,
      };
      expect((await f.handlers.acceptTerms(post(wrongSignerBody))).status).toBe(
        401,
      );
      const signed = await f.sign(alice, terms);
      const body = { ...signed, version: terms.version, contentHash };
      expect(
        (await f.handlers.acceptTerms(post({ ...body, chainId: 1 }))).status,
      ).toBe(400);
      expect((await f.handlers.generateInviteCode(post(signed))).status).toBe(
        409,
      );
      f.moveTime(5 * 60_000);
      expect((await f.handlers.acceptTerms(post(body))).status).toBe(409);
    } finally {
      await f.close();
    }
  });

  it.each([
    { version: 'v2', contentHash },
    { version: terms.version, contentHash: otherHash },
  ])(
    '拒绝非当前条款的签名和 nonce，且不写入同意记录 %o',
    async (unofficial) => {
      const f = await fixture();
      try {
        f.setTerms(unofficial.version, unofficial.contentHash);
        const signed = await f.sign(alice, { ...terms, ...unofficial });
        f.setTerms(terms.version, contentHash);

        const result = await f.handlers.acceptTerms(
          post({ ...signed, ...unofficial }),
        );
        expect(result.status).toBe(400);
        expect(await result.json()).toMatchObject({ error: 'invalid_terms' });
        expect(await f.db.select().from(termsConsents)).toEqual([]);
        const challenge = await f.handlers.nonce(
          post({ address: alice.address, ...terms, ...unofficial }),
        );
        expect(challenge.status).toBe(400);
        expect(await f.db.select().from(nonces)).toHaveLength(1);
      } finally {
        await f.close();
      }
    },
  );

  it('官方条款缺少版本或哈希时拒绝签发挑战和记录同意', async () => {
    const f = await fixture();
    try {
      const signed = await f.sign(alice, terms);
      f.setTerms(terms.version);
      expect(
        (await f.handlers.acceptTerms(post({ ...signed, ...terms }))).status,
      ).toBe(503);
      expect(
        (await f.handlers.nonce(post({ address: alice.address, ...terms })))
          .status,
      ).toBe(503);
      expect(await f.db.select().from(termsConsents)).toEqual([]);
    } finally {
      await f.close();
    }
  });

  it('接受当前官方签名并修复旧流程留下的错误哈希，重复同意保持原时间', async () => {
    const f = await fixture();
    try {
      await f.db.insert(termsConsents).values({
        chainId: deployment.chainId,
        address: alice.address.toLowerCase() as Address,
        version: terms.version,
        contentHash: otherHash,
        signature: '0x01',
        acceptedAt: new Date(now.getTime() - 1000),
      });
      const signed = await f.sign(alice, terms);
      const result = await f.handlers.acceptTerms(
        post({ ...signed, ...terms }),
      );
      expect(result.status).toBe(200);
      expect(await result.json()).toEqual({
        version: terms.version,
        contentHash,
        acceptedAt: now.toISOString(),
      });
      expect(await f.db.select().from(termsConsents)).toMatchObject([
        { contentHash, signature: signed.signature, acceptedAt: now },
      ]);
      f.moveTime(1000);
      const repeat = await f.sign(alice, terms);
      const same = await f.handlers.acceptTerms(post({ ...repeat, ...terms }));
      expect(same.status).toBe(200);
      expect(await same.json()).toMatchObject({
        acceptedAt: now.toISOString(),
      });
    } finally {
      await f.close();
    }
  });

  it('只接收被邀请人本人，对已有交易和自邀拒绝绑定', async () => {
    const f = await fixture();
    try {
      const code = await f.inviteCode();
      await f.setCursor(300);
      const stolen = await f.sign(bob, { purpose: 'invite_bind', code }, alice);
      expect(
        (await f.handlers.bindInvite(post({ ...stolen, code }))).status,
      ).toBe(401);
      const own = await f.sign(alice, { purpose: 'invite_bind', code });
      expect((await f.handlers.bindInvite(post({ ...own, code }))).status).toBe(
        409,
      );
      await f.db.insert(trades).values({
        chainId: deployment.chainId,
        txHash: contentHash,
        blockNumber: 8999n,
        transactionIndex: 0,
        logIndex: 0,
        blockTimestamp: BigInt(now.getTime() / 1_000 - 500),
        market: controller,
        tokenId: 1n,
        user: bob.address.toLowerCase() as Address,
        side: 'buy',
        collateralAmount: 1_000_000n,
        protocolFee: 0n,
        integratorFee: 0n,
        otAmount: 10n,
      });
      const active = await f.sign(bob, { purpose: 'invite_bind', code });
      expect(
        (await f.handlers.bindInvite(post({ ...active, code }))).status,
      ).toBe(409);
      expect(await f.db.select().from(invitations)).toEqual([]);
    } finally {
      await f.close();
    }
  });

  it('索引恰好落后半小时时返回水位，补齐后记录链头且只允许绑定一次', async () => {
    const f = await fixture();
    try {
      const code = await f.inviteCode();
      await f.setCursor(1_800);
      const inviter = alice.address.toLowerCase() as Address;
      const beforeBinding = await getInvites(f.db, deployment.chainId, inviter);
      const signed = await f.sign(bob, { purpose: 'invite_bind', code });
      const res = await f.handlers.bindInvite(post({ ...signed, code }));
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ indexedBlock: '9000' });
      await f.setCursor(1_799);
      f.setHead(9040n);
      expect(
        (await f.handlers.bindInvite(post({ ...signed, code }))).status,
      ).toBe(200);
      expect((await f.db.select().from(invitations))[0].bindingBlock).toBe(
        9040n,
      );
      const afterBinding = await getInvites(f.db, deployment.chainId, inviter);
      expect(afterBinding.invited).toBe(beforeBinding.invited + 1);
      expect(afterBinding.validInvitees).toBe(beforeBinding.validInvitees + 1);
      const again = await f.sign(bob, { purpose: 'invite_bind', code });
      expect(
        (await f.handlers.bindInvite(post({ ...again, code }))).status,
      ).toBe(409);
    } finally {
      await f.close();
    }
  });

  it('普通 nonce 按 IP 限流，不因他人提供地址消耗地址配额，并按受信国家头拦截', async () => {
    vi.stubEnv('TRUST_PROXY', 'true');
    const f = await fixture({ ipLimit: 3, addressLimit: 1 });
    try {
      const body = { address: alice.address, purpose: 'invite_code' };
      const blocked = await f.handlers.nonce(
        post(body, { 'x-vercel-ip-country': 'US' }),
      );
      expect(blocked.status).toBe(451);
      for (let i = 0; i < 3; ++i)
        expect((await f.handlers.nonce(post(body))).status).toBe(200);
      expect((await f.handlers.nonce(post(body))).status).toBe(429);
      expect(await f.db.select().from(rateLimitCounters)).toEqual([
        expect.objectContaining({
          scope: `user:${deployment.chainId}:nonce:ip`,
          count: 3,
        }),
      ]);
    } finally {
      vi.unstubAllEnvs();
      await f.close();
    }
  });

  it('徽章签名只消耗 IP 配额，审计标注请求地址未经鉴权', async () => {
    const f = await fixture({ ipLimit: 2, addressLimit: 1 });
    try {
      const body = { address: alice.address };
      const badge = () => f.handlers.claimBadge(post(body));
      expect((await badge()).status).toBe(200);
      expect((await badge()).status).toBe(200);
      expect((await badge()).status).toBe(429);
      expect(await f.db.select().from(rateLimitCounters)).toEqual([
        expect.objectContaining({
          scope: `user:${deployment.chainId}:badge_claim:ip`,
          count: 2,
        }),
      ]);
      const audit = await f.db.select().from(auditLog);
      expect(audit).toHaveLength(2);
      for (const record of audit)
        expect(record).toMatchObject({
          action: 'user.badge_claim',
          actor: alice.address.toLowerCase(),
          params: { authenticated: false },
        });
    } finally {
      await f.close();
    }
  });

  it('错误签名消耗 IP 配额，只有验签成功才计入地址配额', async () => {
    const f = await fixture({ ipLimit: 3, addressLimit: 1 });
    try {
      const purpose = { purpose: 'invite_code' };
      const impostor = await f.sign(alice, purpose, bob);
      const valid = await f.sign(alice, purpose);
      const second = await f.sign(alice, purpose);
      expect((await f.handlers.generateInviteCode(post(impostor))).status).toBe(
        401,
      );
      expect((await f.handlers.generateInviteCode(post(valid))).status).toBe(
        200,
      );
      expect((await f.handlers.generateInviteCode(post(second))).status).toBe(
        429,
      );
      expect((await f.handlers.generateInviteCode(post(impostor))).status).toBe(
        429,
      );
      expect(await f.db.select().from(rateLimitCounters)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            scope: `user:${deployment.chainId}:invite_code:ip`,
            count: 3,
          }),
          expect.objectContaining({
            scope: `user:${deployment.chainId}:invite_code:address`,
            count: 1,
          }),
        ]),
      );
    } finally {
      await f.close();
    }
  });
});
