import { describe, expect, it } from 'vitest';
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
  termsConsents,
  trades,
} from '../db/schema';
import { createUserWriteHandlers } from './write-handlers';

const deployment = getDeployment('release');
const alice = privateKeyToAccount(
  '0x0000000000000000000000000000000000000000000000000000000000000011',
);
const bob = privateKeyToAccount(
  '0x0000000000000000000000000000000000000000000000000000000000000022',
);
const now = new Date('2026-11-20T12:00:00Z');
const contentHash = `0x${'ab'.repeat(32)}` as Hash;
const controller = deployment.addresses.controller.toLowerCase() as Address;

function post(body: unknown, headers?: Record<string, string>) {
  return new Request('https://kismet.example/api/user', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

async function fixture() {
  const { db, close } = await createTestDb();
  let clock = now;
  let headBlock = 9020n;
  const handlers = createUserWriteHandlers((task) => task(db), {
    chainId: deployment.chainId,
    controller,
    now: () => clock,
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
    ipLimit: 20,
    addressLimit: 10,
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
  };
}

const terms = { purpose: 'terms_consent', version: 'v1', contentHash } as const;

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

  it('拒绝不同签名人、链、用途、条款内容以及过期的签名', async () => {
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
      expect(
        (
          await f.handlers.acceptTerms(
            post({ ...body, contentHash: `0x${'cd'.repeat(32)}` }),
          )
        ).status,
      ).toBe(409);
      f.moveTime(5 * 60_000);
      expect((await f.handlers.acceptTerms(post(body))).status).toBe(409);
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
      const again = await f.sign(bob, { purpose: 'invite_bind', code });
      expect(
        (await f.handlers.bindInvite(post({ ...again, code }))).status,
      ).toBe(409);
    } finally {
      await f.close();
    }
  });

  it('按受信国家头返回 451，在数据库中独立累加 IP 和地址计数', async () => {
    const f = await fixture();
    try {
      const body = { address: alice.address, purpose: 'invite_code' };
      const blocked = await f.handlers.nonce(
        post(body, { 'x-vercel-ip-country': 'US' }),
      );
      expect(blocked.status).toBe(451);
      for (let i = 0; i < 10; ++i)
        expect((await f.handlers.nonce(post(body))).status).toBe(200);
      expect((await f.handlers.nonce(post(body))).status).toBe(429);
      const other = { ...body, address: bob.address };
      for (let i = 0; i < 9; ++i)
        expect((await f.handlers.nonce(post(other))).status).toBe(200);
      expect((await f.handlers.nonce(post(other))).status).toBe(429);
    } finally {
      await f.close();
    }
  });
});
