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
import { DEFAULT_XP_RULES, makeXpSnapshot, xpChecksum } from '../points/rules';
import { getLeaderboard, getLeaderboardRules, getUserXp } from './rewards';
import { getStatus } from './status';

vi.setConfig({ testTimeout: 30_000 });

const deployment = getDeployment('release');
const { chainId } = deployment;
const finished = new Date('2026-07-23T00:00:00Z');
const now = new Date('2026-08-01T00:00:00Z');
const owner = '0x123400000000000000000000000000000000abcd' as Address;
const next = '0x123400000000000000000000000000000000abce' as Address;
const hash = `0x${'01'.repeat(32)}` as Hash;

const oldRules = {
  ...DEFAULT_XP_RULES,
  version: 'v-older',
  effectiveAt: finished.toISOString(),
};
const snapshot = makeXpSnapshot(oldRules, new Set());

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
      config: snapshot,
      configChecksum: xpChecksum(snapshot),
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

  it('首周没有结算也按本周预估建立累计排名', async () => {
    const engine = await import('../points/engine');
    const original = engine.createPointsEngine;
    const spy = vi
      .spyOn(engine, 'createPointsEngine')
      .mockImplementation((options) => ({
        ...original(options),
        estimateCurrentWeek: async (at) => ({
          ...(await original(options).estimateCurrentWeek(at)),
          results: new Map([
            [
              owner,
              {
                xp: 70n,
                referralXp: 5n,
                volume: 0n,
                holdingScore: 0n,
                blitzXp: 0n,
              },
            ],
          ]),
        }),
      }));
    const empty = await createTestDb();
    try {
      const result = await getLeaderboard(
        empty.db,
        deployment,
        { scope: 'total', viewer: owner },
        now,
      );
      expect(result).toMatchObject({
        settledWeeks: [],
        distributedXp: '0',
        currentWeekEstimatedXp: '75',
        viewerEntry: { rank: 1, totalXp: '75', weekDelta: '75' },
      });
      const combined = await getLeaderboard(
        db,
        deployment,
        { scope: 'total', viewer: owner },
        now,
      );
      expect(combined).toMatchObject({
        distributedXp: '38',
        currentWeekEstimatedXp: '75',
        viewerEntry: { rank: 1, totalXp: '98', weekDelta: '75' },
      });
    } finally {
      spy.mockRestore();
      await empty.close();
    }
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
        blitzXp: '0',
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
        shareId: expect.stringMatching(/^[0-9a-f]{64}$/),
        weekDelta: '0',
        previousWeekDelta: '-23',
        xp: '20',
        referralXp: '3',
        totalXp: '23',
      },
      {
        rank: 2,
        address: '0x1234…abce',
        shareId: expect.stringMatching(/^[0-9a-f]{64}$/),
        weekDelta: '0',
        previousWeekDelta: '-15',
        xp: '12',
        referralXp: '3',
        totalXp: '15',
      },
    ]);
  });

  it('用完整地址计算当前排名，并公开可选的已结算周', async () => {
    const matched = await getLeaderboard(
      db,
      deployment,
      { scope: 'total', viewer: owner },
      now,
    );
    expect(matched.viewerRank).toBe(1);
    const sameMask = '0x123411111111111111111111111111111111abcd' as Address;
    const unmatched = await getLeaderboard(
      db,
      deployment,
      { scope: 'total', viewer: sameMask },
      now,
    );
    expect(unmatched.viewerRank).toBeUndefined();
    const current = await getLeaderboard(
      db,
      deployment,
      { scope: 'week' },
      now,
    );
    expect(current.settledWeeks).toEqual(['2026-07-23']);
  });

  it('通过 HTTP 契约返回全榜统计及第 103 名的钱包', async () => {
    const viewer = '0xaa00000000000000000000000000000000000000';
    await db.insert(xpWeekResults).values(
      Array.from({ length: 101 }, (_, index) => ({
        chainId,
        weekStart: finished,
        holdingScore: 0n,
        volume: 0n,
        address: (index === 100
          ? viewer
          : `0x${index.toString(16).padStart(40, '0')}`) as Address,
        xp: index === 100 ? 1n : 10n,
      })),
    );
    const handler = createReadHandler(
      readEndpoints.leaderboard,
      ({ db, query }) => getLeaderboard(db, deployment, query, now),
      {
        withDb: (load) => load(db),
        chainId: () => chainId,
        rateLimit: () => true,
      },
    );
    const response = await handler(
      new Request(
        `https://test.example/api/leaderboard?scope=total&viewer=${viewer}`,
      ),
    );
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload).toMatchObject({
      distributedXp: '1039',
      rankedTraders: 103,
      settledWeeks: ['2026-07-23'],
      lastSettledAt: expect.any(String),
      viewerRank: 103,
      viewerEntry: {
        rank: 103,
        shareId: expect.stringMatching(/^[0-9a-f]{64}$/),
        address: '0xaa00…0000',
      },
    });
    expect(payload.entries).toHaveLength(100);
    expect(JSON.stringify(payload)).not.toContain(viewer);
    const byShareId = await getLeaderboard(
      db,
      deployment,
      { scope: 'total' },
      now,
      payload.viewerEntry.shareId,
    );
    expect(byShareId.viewerEntry).toEqual(payload.viewerEntry);
    const week = await getLeaderboard(
      db,
      deployment,
      { scope: 'week', week: '2026-07-23', viewer },
      now,
    );
    expect(week.viewerEntry).toMatchObject({
      weekDelta: '1',
      previousWeekDelta: null,
    });
  });

  it('通过规则接口读取已校验的历史配置及周结算时点', async () => {
    const handler = createReadHandler(
      readEndpoints.xpRules,
      ({ db, query }) => getLeaderboardRules(db, deployment, query, now),
      {
        withDb: (load) => load(db),
        chainId: () => chainId,
        rateLimit: () => true,
      },
    );
    const result = await handler(
      new Request('https://test.example/api/xp/rules?week=2026-07-23'),
    );
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({
      rules: oldRules,
      estimated: false,
      configChecksum: xpChecksum(snapshot),
      settlesAfter: '2026-07-30T01:00:00.000Z',
    });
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
