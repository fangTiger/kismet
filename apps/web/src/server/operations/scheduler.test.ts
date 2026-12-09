import { setTimeout as delay } from 'node:timers/promises';
import { blitzDeployment, getDeployment } from 'kismet-sdk';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from 'vitest';
import { recentBlitzArchive } from '../blitz/archive';
import { acquireLease, releaseLease } from '../db/locks';
import {
  blitzIndexCursor,
  jobLock,
  receiptQueue,
  scheduleStatus,
} from '../db/schema';
import { createTestDb } from '../db/testing';
import { createArcIndexer } from '../indexer/indexer';
import { indexLeaseName } from '../indexer/receipts';
import { runMonitoring } from '../monitoring/monitor';
import { createPointsEngine } from '../points/engine';
import { createArcOperations } from './runtime';
import { runSchedule } from './scheduler';

vi.setConfig({ testTimeout: 30_000 });

const { advanceBlitz, reconcileBlitz } = vi.hoisted(() => ({
  advanceBlitz: vi.fn(async () => 20n),
  reconcileBlitz: vi.fn(async () => ({ matches: false })),
}));
vi.mock('../blitz/indexer', () => ({
  createBlitzIndexer: () => ({ advance: advanceBlitz }),
}));
vi.mock('../monitoring/blitz', () => ({ reconcileBlitz }));

vi.mock('node:timers/promises', async (original) => ({
  ...(await original<typeof import('node:timers/promises')>()),
  setTimeout: vi.fn(),
}));
vi.mock('../indexer/indexer', async (original) => ({
  ...(await original<typeof import('../indexer/indexer')>()),
  createArcIndexer: vi.fn(),
}));
vi.mock('../blitz/archive', () => ({ recentBlitzArchive: vi.fn() }));
vi.mock('../monitoring/monitor', () => ({ runMonitoring: vi.fn() }));
vi.mock('../points/engine', () => ({ createPointsEngine: vi.fn() }));
vi.mock('./runtime', () => ({ createArcOperations: vi.fn() }));

const deployment = getDeployment('release');
const name = indexLeaseName(deployment);
const now = new Date('2026-08-10T10:00:00Z');
const previous = new Date(now.getTime() - 60_000);
const getHead = vi.fn(async () => 20n);
const advance = vi.fn(async () => 20n);
const reconcileOutstandingCollateral = vi.fn(async () => {});
const runOpenMarkets = vi.fn(async () => {});
const runTimeoutSettlements = vi.fn(async () => {});
const reconcileResolutionAudits = vi.fn(async () => {});
const settlePendingWeeks = vi.fn(async () => []);
const report = vi.fn(async () => {});
let fixture: Awaited<ReturnType<typeof createTestDb>>;

beforeAll(async () => {
  fixture = await createTestDb();
});
afterAll(async () => fixture.close());

beforeEach(async () => {
  const { db } = fixture;
  await db.delete(jobLock);
  await db.delete(blitzIndexCursor);
  await db.delete(receiptQueue);
  await db.delete(scheduleStatus);
  await db.insert(scheduleStatus).values({
    chainId: deployment.chainId,
    lastSuccessAt: previous,
  });
  expect(await acquireLease(db, name, 'receipt-request', 30_000)).toBe(true);
  vi.setSystemTime(now);
  vi.stubEnv('SCHEDULE_INDEX_LEASE_WAIT_MS', undefined);
  vi.stubEnv('KISMET_DEPLOYMENT', 'release');
  vi.mocked(delay).mockImplementation(async (ms) => {
    vi.setSystemTime(Date.now() + (ms ?? 0));
  });
  vi.mocked(createArcIndexer).mockReturnValue({
    deployment,
    getCursor: vi.fn(async () => ({ blockNumber: 12n })),
    getHead,
    advance,
    reconcileOutstandingCollateral,
  } as unknown as ReturnType<typeof createArcIndexer>);
  vi.mocked(createArcOperations).mockReturnValue({
    deployment,
    wallet: deployment.config.hotWallet,
    report,
    runOpenMarkets,
    runTimeoutSettlements,
    reconcileResolutionAudits,
  } as unknown as ReturnType<typeof createArcOperations>);
  vi.mocked(runMonitoring).mockResolvedValue();
  vi.mocked(createPointsEngine).mockReturnValue({
    settlePendingWeeks,
  } as unknown as ReturnType<typeof createPointsEngine>);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it('回执释放索引租约后重试成功，监控阶段执行 USDC 对账', async () => {
  const { db } = fixture;
  vi.mocked(delay).mockImplementationOnce(async () => {
    expect(await releaseLease(db, name, 'receipt-request')).toBe(true);
  });
  expect(await runSchedule(db)).toMatchObject({ status: 'success' });
  expect(delay).toHaveBeenCalledExactlyOnceWith(1_000);
  expect(advance).toHaveBeenCalledExactlyOnceWith(
    20n,
    expect.objectContaining({ deadline: now.getTime() + 60_000 }),
  );
  expect(reconcileOutstandingCollateral).toHaveBeenCalledOnce();
  expect(vi.mocked(runMonitoring).mock.invocationCallOrder[0]).toBeLessThan(
    reconcileOutstandingCollateral.mock.invocationCallOrder[0],
  );
  expect(
    reconcileOutstandingCollateral.mock.invocationCallOrder[0],
  ).toBeLessThan(settlePendingWeeks.mock.invocationCallOrder[0]);
  expect(report).not.toHaveBeenCalled();
});

it('索引租约持续占用时等满配置时间并跳过，后续成功仍更新调度心跳', async () => {
  const { db } = fixture;
  vi.stubEnv('SCHEDULE_INDEX_LEASE_WAIT_MS', '10000');
  const lastSuccessAt = new Date(now.getTime() + 10_000);
  expect(await runSchedule(db)).toEqual({
    status: 'success',
    skipped: [{ step: 'index', reason: 'lease-occupied' }],
    lastSuccessfulScheduleAt: lastSuccessAt.toISOString(),
  });
  expect(delay).toHaveBeenCalledTimes(10);
  expect(getHead).not.toHaveBeenCalled();
  expect(runOpenMarkets).toHaveBeenCalledOnce();
  expect(runTimeoutSettlements).toHaveBeenCalledOnce();
  expect(reconcileResolutionAudits).toHaveBeenCalledOnce();
  expect(runMonitoring).toHaveBeenCalledOnce();
  expect(reconcileOutstandingCollateral).toHaveBeenCalledOnce();
  expect(settlePendingWeeks).toHaveBeenCalledOnce();
  expect(report).not.toHaveBeenCalled();
  expect(await db.select().from(scheduleStatus)).toMatchObject([
    { lastSuccessAt },
  ]);
});

it('市场索引租约占用时仍推进 Blitz，并在监控阶段执行对账', async () => {
  const { db } = fixture;
  vi.mocked(delay).mockImplementation(async (ms) => {
    expect(advanceBlitz).toHaveBeenCalledOnce();
    vi.setSystemTime(Date.now() + (ms ?? 0));
  });
  expect(await runSchedule(db)).toMatchObject({ status: 'success' });
  expect(advanceBlitz).toHaveBeenCalledExactlyOnceWith(undefined, {
    deadline: now.getTime() + 60_000,
  });
  expect(reconcileBlitz).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ db, report, deadline: now.getTime() + 270_000 }),
  );
  expect(reconcileBlitz.mock.invocationCallOrder[0]).toBeLessThan(
    settlePendingWeeks.mock.invocationCallOrder[0],
  );
});

it('Blitz 推进后只清理该部署水位内的 Blitz 回执', async () => {
  const { db } = fixture;
  const chainId = deployment.chainId;
  const blitz = blitzDeployment.addresses.blitz.toLowerCase() as `0x${string}`;
  const indexed = `0x${'11'.repeat(32)}` as const;
  const waiting = `0x${'22'.repeat(32)}` as const;
  const market = `0x${'33'.repeat(32)}` as const;
  const rewound = `0x${'44'.repeat(32)}` as const;
  // 推进返回后，另一索引任务已经把水位回退到 19。
  await db.insert(blitzIndexCursor).values({
    chainId,
    verifyingContract: blitz,
    blockNumber: 19n,
    blockHash: `0x${'ab'.repeat(32)}`,
    blockTimestamp: 1n,
  });
  await db.insert(receiptQueue).values([
    { chainId, blitz, txHash: indexed, blockNumber: 19n },
    { chainId, blitz, txHash: waiting, blockNumber: 21n },
    { chainId, txHash: market, blockNumber: 20n },
    { chainId, blitz, txHash: rewound, blockNumber: 20n },
  ]);

  expect(await runSchedule(db)).toMatchObject({ status: 'success' });
  expect(
    (await db.select().from(receiptQueue)).map(({ txHash }) => txHash).sort(),
  ).toEqual([waiting, market, rewound]);
});

it('索引租约跳过后其他步骤失败时保留之前的调度心跳', async () => {
  const { db } = fixture;
  runOpenMarkets.mockRejectedValueOnce(new Error('模拟开市失败'));
  expect(await runSchedule(db)).toEqual({
    status: 'failed',
    failed: ['open-markets'],
    skipped: [{ step: 'index', reason: 'lease-occupied' }],
  });
  expect(delay).toHaveBeenCalledTimes(15);
  expect(settlePendingWeeks).toHaveBeenCalledOnce();
  expect(report).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      type: 'schedule-step-failed',
      subject: 'open-markets',
    }),
  );
  expect(await db.select().from(scheduleStatus)).toMatchObject([
    { lastSuccessAt: previous },
  ]);
});

it('获得租约后的索引 RPC 故障仍记为失败并保留调度心跳', async () => {
  const { db } = fixture;
  expect(await releaseLease(db, name, 'receipt-request')).toBe(true);
  getHead.mockRejectedValueOnce(new Error('模拟索引 RPC 故障'));
  expect(await runSchedule(db)).toEqual({
    status: 'failed',
    failed: ['index'],
  });
  expect(delay).not.toHaveBeenCalled();
  expect(settlePendingWeeks).toHaveBeenCalledOnce();
  expect(report).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ type: 'schedule-step-failed', subject: 'index' }),
  );
  expect(await db.select().from(scheduleStatus)).toMatchObject([
    { lastSuccessAt: previous },
  ]);
});

it('成功调度输出各步骤耗时和已推进区块数', async () => {
  const { db } = fixture;
  await releaseLease(db, name, 'receipt-request');
  const log = vi.spyOn(console, 'info').mockImplementation(() => {});
  try {
    await runSchedule(db);
    expect(log).toHaveBeenCalledOnce();
    expect(JSON.parse(log.mock.calls[0][0])).toMatchObject({
      scope: 'schedule',
      operation: 'summary',
      durationMs: 0,
      indexedBlocks: '8',
      steps: {
        index: { status: 'success', durationMs: 0 },
        'open-markets': { status: 'success', durationMs: 0 },
        monitoring: { status: 'success', durationMs: 0 },
        'blitz-archive': { status: 'success', durationMs: 0 },
        'blitz-settle': { status: 'skipped', durationMs: 0 },
        'points-settlement': { status: 'success', durationMs: 0 },
      },
    });
  } finally {
    log.mockRestore();
  }
});

it('Blitz 归档在积分前且本地未配置时跳过', async () => {
  const { db } = fixture;
  await releaseLease(db, name, 'receipt-request');
  await runSchedule(db);
  expect(
    vi.mocked(recentBlitzArchive).mock.invocationCallOrder[0],
  ).toBeLessThan(settlePendingWeeks.mock.invocationCallOrder[0]);
  vi.mocked(recentBlitzArchive).mockClear();
  vi.stubEnv('KISMET_DEPLOYMENT', 'local');
  vi.stubEnv('KISMET_LOCAL_BLITZ_DEPLOYMENT', undefined);
  await runSchedule(db);
  expect(recentBlitzArchive).not.toHaveBeenCalled();
});
