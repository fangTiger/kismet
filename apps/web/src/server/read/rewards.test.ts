import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getDeployment } from 'kismet-sdk';
import type { Address, Hash } from 'viem';
import { readEndpoints } from 'kismet-api';
import { createReadHandler } from '../api/read';
import type { Database } from '../db/client';
import {
  governanceEvents,
  indexCursor,
  ruleVersions,
  xpWeekResults,
  xpWeekSnapshots,
} from '../db/schema';
import { createTestDb } from '../db/testing';
import { DEFAULT_XP_RULES } from '../points/rules';
import { getLeaderboard, getUserXp } from './rewards';
import { getStatus } from './status';

const deployment = getDeployment('release');
const { chainId } = deployment;
const finished = new Date('2026-07-23T00:00:00Z');
const now = new Date('2026-08-01T00:00:00Z');
const owner = '0x123400000000000000000000000000000000abcd' as Address;
const next = '0x123400000000000000000000000000000000abce' as Address;
const hash = `0x${'01'.repeat(32)}` as Hash;

describe('XP 与系统状态', () => {
  let db: Database;
  let close: () => Promise<void>;

  beforeAll(async () => {
    ({ db, close } = await createTestDb());
    await db.insert(ruleVersions).values({
      version: 'v-older',
      config: {
        ...DEFAULT_XP_RULES,
        version: 'v-older',
        effectiveAt: finished.toISOString(),
      },
      effectiveAt: finished,
    });
    await db.insert(xpWeekSnapshots).values({
      chainId,
      weekStart: finished,
      ruleVersion: 'v-older',
      config: {},
      configChecksum: hash,
      indexedBlock: 500n,
    });
    await db.insert(xpWeekResults).values([
      {
        chainId,
        weekStart: finished,
        address: owner,
        xp: 20n,
        referralXp: 3n,
        holdingScore: 1_000_000n,
        volume: 400_000n,
      },
      {
        chainId,
        weekStart: finished,
        address: next,
        xp: 12n,
        referralXp: 3n,
        holdingScore: 0n,
        volume: 0n,
      },
    ]);
    await db.insert(indexCursor).values({
      chainId,
      controller: deployment.addresses.controller.toLowerCase() as Address,
      blockNumber: 500n,
      headBlock: 600n,
      blockTimestamp: BigInt(now.getTime() / 1000) - 1800n,
      lastSuccessAt: new Date(now.getTime() - 60_000),
    });
    await db.insert(governanceEvents).values({
      chainId,
      address: deployment.addresses.controller.toLowerCase() as Address,
      eventName: 'Paused',
      args: {},
      txHash: hash,
      blockNumber: 400n,
      blockTimestamp: BigInt(now.getTime() / 1000) - 2100n,
      transactionIndex: 0,
      logIndex: 0,
    });
  });

  afterAll(async () => {
    await close?.();
  });

  it('返回最终周的规则版本、分项及累计 XP', async () => {
    const result = await getUserXp(
      db,
      deployment,
      owner,
      { week: '2026-07-23' },
      now,
    );
    expect(result.totalXp).toBe('23');
    expect(result.weeks).toEqual([
      {
        week: '2026-07-23',
        estimated: false,
        ruleVersion: 'v-older',
        xp: '20',
        referralXp: '3',
        holdingScore: '1000000',
        volume: '400000',
        totalXp: '23',
      },
    ]);
  });

  it('对累计排行脱敏、排序并保留邀请分', async () => {
    const leaderboard = await getLeaderboard(
      db,
      deployment,
      { scope: 'total' },
      now,
    );
    expect(leaderboard.entries).toEqual([
      {
        rank: 1,
        address: '0x1234…abcd',
        xp: '20',
        referralXp: '3',
        totalXp: '23',
      },
      {
        rank: 2,
        address: '0x1234…abce',
        xp: '12',
        referralXp: '3',
        totalXp: '15',
      },
    ]);
  });

  it('用完整地址计算当前排名，并公开可选的已结算周', async () => {
    const matched = await getLeaderboard(db, deployment, { scope: 'total', viewer: owner }, now);
    expect(matched.viewerRank).toBe(1);
    const sameMask = '0x123411111111111111111111111111111111abcd' as Address;
    const unmatched = await getLeaderboard(db, deployment, { scope: 'total', viewer: sameMask }, now);
    expect(unmatched.viewerRank).toBeUndefined();
    const current = await getLeaderboard(db, deployment, { scope: 'week' }, now);
    expect(current.settledWeeks).toEqual(['2026-07-23']);
  });

  it('当前周通过真实读处理器标注预估，并按 minBlock 禁用缓存', async () => {
    const handler = createReadHandler(
      readEndpoints.userXp,
      ({ db, params, query }) =>
        getUserXp(db, deployment, params.address, query, now),
      {
        withDb: (load) => load(db),
        chainId: () => chainId,
        controller: () => deployment.addresses.controller,
        rateLimit: () => true,
      },
    );
    const result = await handler(
      new Request('https://test.example/api/users/account/xp?minBlock=500'),
      { address: owner },
    );
    expect(result.status).toBe(200);
    expect(result.headers.get('Cache-Control')).toBe('no-store');
    expect(await result.json()).toMatchObject({
      totalXp: '23',
      weeks: [
        { week: '2026-07-30', estimated: true },
        { week: '2026-07-23', estimated: false },
      ],
    });
  });

  it('按游标区块时间识别延迟，并读取索引中的暂停状态', async () => {
    const status = await getStatus(db, deployment, now);
    expect(status).toMatchObject({
      chainId,
      deployment: 'release',
      paused: true,
      indexedBlock: '500',
      headBlock: '600',
      indexLagSeconds: 1800,
      stale: true,
      lastSuccessfulScheduleAt: null,
    });
  });

  it('同链 ID 的另一套部署不显示本套部署的索引水位', async () => {
    const status = await getStatus(db, getDeployment('drill'), now);
    expect(status).toMatchObject({
      deployment: 'drill',
      indexedBlock: null,
      headBlock: null,
      lastSuccessfulIndexAt: null,
      indexLagSeconds: null,
      stale: true,
      paused: null,
    });
  });

  it('未来生效的 XP 参数不会提前出现在状态或个人 XP', async () => {
    vi.stubEnv(
      'XP_RULES',
      JSON.stringify({
        ...DEFAULT_XP_RULES,
        version: 'v-future',
        effectiveAt: '2027-01-01T00:00:00Z',
      }),
    );
    try {
      const status = await getStatus(db, deployment, now);
      const xp = await getUserXp(
        db,
        deployment,
        owner,
        { week: '2026-07-30' },
        now,
      );
      expect(status.ruleVersion).toBe('v-older');
      expect(xp.currentRules.version).toBe('v-older');
      expect(xp.weeks[0]?.ruleVersion).toBe('v-older');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
