import { createOpenApiDocument } from 'kismet-api/openapi';
import { blitzDeployment, getDeployment, kismetBlitzAbi } from 'kismet-sdk';
import { decodeFunctionData, erc20Abi, type Hex } from 'viem';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { BlitzRpc } from '../blitz/chain';
import { blitzPayload, blitzSignature, circleAccounts } from '../db/schema';
import { createTestDb } from '../db/testing';
import { createCircleApi } from './api';
import { issueSession } from './identity';
import { createCircleRoutes } from './routes';

vi.setConfig({ testTimeout: 30_000 });

const account = '0x0000000000000000000000000000000000000011';
const signer =
  blitzDeployment.config.initialSigner.toLowerCase() as `0x${string}`;
const params = {
  minBet: 1_000_000n,
  maxUserBet: 50_000_000n,
  maxRoundPool: 1_000_000_000n,
  maxOutcomePool: 500_000_000n,
  signer,
};
const pendingRound = { status: 1, params, total: 0n, stakes: [0n, 0n, 0n] };
const start = blitzDeployment.config.genesis + 60;
const end = start + 60;
const signature = `0x${'11'.repeat(65)}` as const;
const evidenceHash = `0x${'22'.repeat(32)}` as const;
const fetcher = vi.fn<typeof fetch>(async (url, options) =>
  Response.json({
    data: String(url).endsWith('/token')
      ? { userToken: 'test-token', encryptionKey: 'test-key' }
      : {
          challengeId: JSON.parse(String(options?.body))
            .idempotencyKey as string,
        },
  }),
);
const getBlock = vi.fn(async () => ({
  number: 10n,
  timestamp: BigInt(blitzDeployment.config.genesis + 1),
}));
const readContract = vi.fn(
  async ({ functionName }: { functionName: string }) => {
    switch (functionName) {
      case 'currentParams':
        return params;
      case 'roundInfo':
        return pendingRound;
      case 'positionInfo':
        return { stakes: [0n, 0n, 0n] };
      case 'paused':
      case 'quarantinedSigners':
        return false;
      default:
        throw new Error(`未配置的链读 ${functionName}`);
    }
  },
);

let fixture: Awaited<ReturnType<typeof createTestDb>>;
let routes: ReturnType<typeof createCircleRoutes>;
let cookie: string;

beforeAll(async () => {
  fixture = await createTestDb();
  const userId = 'kismet_blitz_fixture';
  const now = new Date();
  await fixture.db.insert(circleAccounts).values({
    userId,
    recoveryCodeHash: evidenceHash,
    createdAt: now,
    lastSeenAt: now,
    walletId: 'fixture-wallet',
    walletAddress: account,
  });
  cookie = (await issueSession(fixture.db, userId, now)).cookie.split(';')[0];
  const rpc = { getBlock, readContract } as unknown as BlitzRpc;
  routes = createCircleRoutes((task) => task(fixture.db), {
    circle: createCircleApi('fixture-key', fetcher),
    deployment: getDeployment('release'),
    feeStrategy: 'level',
    now: () => now,
    readLimits: vi.fn(),
    quoteBuy: vi.fn(),
    outcomeBalance: vi.fn(),
    estimate: vi.fn(),
    restrictedCountries: ['CN'],
    blitz: () => ({ deployment: blitzDeployment, rpc }),
  });
});

afterAll(async () => fixture?.close());

let key = 0;
function request(fields: Record<string, unknown>, headers?: HeadersInit) {
  const all = new Headers(headers);
  all.set('cookie', cookie);
  return new Request('https://kismet.example/api/circle/challenges/contract', {
    method: 'POST',
    headers: all,
    body: JSON.stringify({ key: `blitz-fixture-${++key}`, account, ...fields }),
  });
}

async function submit(fields: Record<string, unknown>) {
  const response = await routes.contract(request(fields));
  expect(response.status).toBe(200);
  const execution = fetcher.mock.calls
    .filter(([url]) => String(url).endsWith('/contractExecution'))
    .at(-1);
  const payload = JSON.parse(String(execution?.[1]?.body)) as {
    contractAddress: string;
    callData: Hex;
    idempotencyKey: string;
  };
  expect(await response.json()).toEqual({
    challengeId: payload.idempotencyKey,
  });
  return payload;
}

describe('Circle Blitz 意图', () => {
  it('只为 Blitz 生成有上限的 USDC 授权', async () => {
    const tx = await submit({ kind: 'blitzApprove', amount: '5000000000' });
    expect(tx.contractAddress.toLowerCase()).toBe(
      blitzDeployment.config.usdc.toLowerCase(),
    );
    expect(decodeFunctionData({ abi: erc20Abi, data: tx.callData })).toEqual({
      functionName: 'approve',
      args: [blitzDeployment.addresses.blitz, 5_000_000_000n],
    });
    expect(
      (
        await routes.contract(
          request({ kind: 'blitzApprove', amount: '5000000001' }),
        )
      ).status,
    ).toBe(400);
  });

  it('校验下注窗口、当前轮号、结果和金额', async () => {
    const input = {
      kind: 'blitzBet',
      roundId: '0',
      outcome: 2,
      amount: '1000000',
    };
    const tx = await submit(input);
    expect(tx.contractAddress.toLowerCase()).toBe(
      blitzDeployment.addresses.blitz.toLowerCase(),
    );
    expect(
      decodeFunctionData({ abi: kismetBlitzAbi, data: tx.callData }),
    ).toEqual({
      functionName: 'bet',
      args: [0n, 2, 1_000_000n],
    });
    for (const invalid of [
      { roundId: '1' },
      { outcome: 3 },
      { amount: '999999' },
      { amount: '50000001' },
    ])
      expect(
        (await routes.contract(request({ ...input, ...invalid }))).status,
      ).toBe(400);
    getBlock.mockResolvedValueOnce({
      number: 10n,
      timestamp: BigInt(start - 2),
    });
    expect((await routes.contract(request(input))).status).toBe(400);
  });

  it('限制领取的轮次数，并应用写入地区策略', async () => {
    const tx = await submit({ kind: 'blitzClaim', roundIds: ['0', '1'] });
    expect(
      decodeFunctionData({ abi: kismetBlitzAbi, data: tx.callData }),
    ).toEqual({
      functionName: 'claim',
      args: [[0n, 1n]],
    });
    vi.stubEnv('TRUST_PROXY', 'true');
    try {
      const blocked = await routes.contract(
        request(
          { kind: 'blitzClaim', roundIds: ['0'] },
          { 'x-vercel-ip-country': 'CN' },
        ),
      );
      expect(blocked.status).toBe(451);
    } finally {
      vi.unstubAllEnvs();
    }
    for (const roundIds of [
      [],
      Array.from({ length: 51 }, (_, i) => String(i)),
    ])
      expect(
        (await routes.contract(request({ kind: 'blitzClaim', roundIds })))
          .status,
      ).toBe(400);
  });

  it('总池或所选结果池超额时拒绝生成下注挑战', async () => {
    const input = {
      kind: 'blitzBet',
      roundId: '0',
      outcome: 2,
      amount: '1000000',
    };
    readContract.mockResolvedValueOnce({
      ...pendingRound,
      total: params.maxRoundPool,
    });
    expect((await routes.contract(request(input))).status).toBe(400);
    readContract.mockResolvedValueOnce({
      ...pendingRound,
      total: params.maxOutcomePool,
      stakes: [0n, 0n, params.maxOutcomePool],
    });
    expect((await routes.contract(request(input))).status).toBe(400);
  });

  it('仅组装本服务发布的轮次签名包', async () => {
    const input = { kind: 'blitzSettleAndClaim', roundId: '0' };
    expect((await routes.contract(request(input))).status).toBe(409);
    expect(
      (
        await routes.contract(
          request({ ...input, signature, prices: ['1', '2', '3'] }),
        )
      ).status,
    ).toBe(400);
    const rows = await fixture.db
      .insert(blitzPayload)
      .values(
        [start, end].map<typeof blitzPayload.$inferInsert>((t) => ({
          chainId: blitzDeployment.chainId,
          verifyingContract:
            blitzDeployment.addresses.blitz.toLowerCase() as `0x${string}`,
          t,
          kind: 'snapshot',
          prices: ['1', '2', '3'],
          evidenceHash,
          evidence: '{}',
        })),
      )
      .returning();
    await fixture.db
      .insert(blitzSignature)
      .values(rows.map(({ id }) => ({ payloadId: id, signer, signature })));
    const tx = await submit(input);
    expect(
      decodeFunctionData({ abi: kismetBlitzAbi, data: tx.callData }),
    ).toEqual({
      functionName: 'settleAndClaim',
      args: [
        0n,
        { t: BigInt(start), prices: [1n, 2n, 3n], evidenceHash },
        { t: BigInt(end), prices: [1n, 2n, 3n], evidenceHash },
        signature,
        signature,
      ],
    });
  });

  it('在 OpenAPI 中公布四种 Blitz 意图及回执范围', () => {
    const { paths } = createOpenApiDocument();
    const contract = paths?.['/api/circle/challenges/contract']?.post;
    for (const kind of [
      'blitzApprove',
      'blitzBet',
      'blitzClaim',
      'blitzSettleAndClaim',
    ])
      expect(JSON.stringify(contract?.requestBody)).toContain(kind);
    expect(paths?.['/api/index/receipt']?.post?.description).toContain('Blitz');
  });
});
