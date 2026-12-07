import { getDeployment } from 'kismet-sdk';
import { zeroHash, type Address, type Hash } from 'viem';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import type { Database } from '../db/client';
import {
  alerts,
  auditLog,
  governanceEvents,
  indexCursor,
  markets,
  monitorCursor,
  pendingTx,
  questions,
  resolutions,
  transactionAttempts,
} from '../db/schema';
import { createTestDb } from '../db/testing';
import {
  acknowledgeAlert,
  createAlertSink,
  listAlerts,
  type AlertSink,
} from './alerts';
import { checkSolvency, runMonitoring } from './monitor';
import type { MonitorCall } from './chain';

const deployment = getDeployment('release');
const chainId = deployment.chainId;
const { controller } = deployment.addresses;
const market = '0xe000000000000000000000000000000000000001' as Address;
const oddRoleAccount = '0xe000000000000000000000000000000000000002' as Address;
const now = new Date('2026-08-10T10:00:00Z');
const time = BigInt(now.getTime() / 1000);
const block = BigInt(deployment.blockNumber + 10);

function hash(value: number): Hash {
  return `0x${value.toString(16).padStart(64, '0')}`;
}

const warning = {
  level: 'warning',
  type: 'test',
  subject: market,
  details: {},
} as const;

describe('监控', () => {
  let db: Database;
  let close: () => Promise<void>;

  beforeAll(async () => {
    ({ db, close } = await createTestDb());
  });
  afterAll(async () => close?.());

  beforeEach(async () => {
    for (const table of [
      alerts,
      auditLog,
      governanceEvents,
      indexCursor,
      markets,
      monitorCursor,
      questions,
      resolutions,
      transactionAttempts,
      pendingTx,
    ])
      await db.delete(table);
  });

  it('并发告警只推送一次，并在冷却后重新推送', async () => {
    const push = vi.fn(async () => {});
    const report = createAlertSink(db, { now: () => now, push });
    await Promise.all([report(warning), report(warning), report(warning)]);
    expect(push).toHaveBeenCalledTimes(1);
    expect(await listAlerts(db)).toMatchObject([
      { count: 3, firstSeenAt: now, lastSeenAt: now },
    ]);
    await createAlertSink(db, {
      now: () => new Date(now.getTime() + 60 * 60_000),
      push,
    })(warning);
    expect(push).toHaveBeenCalledTimes(2);
  });

  it('已确认告警在冷却期内复发时重新待确认且不重复推送', async () => {
    const push = vi.fn(async () => {});
    const report = createAlertSink(db, { now: () => now, push });
    await report(warning);
    const [alert] = await listAlerts(db);
    expect(
      await acknowledgeAlert(db, { id: alert.id, chainId, actor: market }),
    ).toBe(true);
    await report(warning);
    expect(await listAlerts(db, { includeAcknowledged: false })).toMatchObject([
      {
        id: alert.id,
        count: 2,
        acknowledgedAt: null,
        acknowledgedBy: null,
        lastNotifiedAt: now,
      },
    ]);
    expect(push).toHaveBeenCalledTimes(1);
  });

  it('推送失败保留告警，确认与审计在同一事务内写入', async () => {
    await createAlertSink(db, {
      push: async () => {
        throw new Error('模拟推送中断');
      },
    })(warning);
    const [alert] = await listAlerts(db);
    expect(
      await acknowledgeAlert(db, { id: alert.id, chainId, actor: market }),
    ).toBe(true);
    expect(await listAlerts(db, { includeAcknowledged: false })).toEqual([]);
    expect(await db.select().from(auditLog)).toMatchObject([
      {
        chainId,
        actor: market,
        action: 'alert.acknowledge',
        params: { id: alert.id },
      },
    ]);
  });

  async function insertMarket(
    status: 'unresolved' | 'finalised' = 'unresolved',
    totalMarketCap = 100n,
  ) {
    await db.insert(questions).values({
      chainId,
      questionId: hash(7),
      oracle: deployment.addresses.adaptor,
      creator: deployment.addresses.adaptor,
      title: '偿付监控',
      timestampEnd: time,
      ancillaryData: '0x',
      status,
    });
    await db.insert(markets).values({
      chainId,
      market,
      questionId: hash(7),
      collateral: deployment.config.collateral,
      curve: deployment.addresses.curve,
      timestampStart: time,
      totalMarketCap,
    });
  }

  it('同一区块查询余额与奖池，并为缺口附暂停建议', async () => {
    await insertMarket();
    const rpc = {
      multicall: vi.fn(async () => [
        { status: 'success' as const, result: 80n },
        { status: 'success' as const, result: 100n },
      ]),
    };
    const report = vi.fn<AlertSink>(async () => {});
    await checkSolvency({ db, chainId, blockNumber: block, rpc, report });
    expect(rpc.multicall).toHaveBeenCalledWith(
      expect.objectContaining({
        blockNumber: block,
        deployless: true,
        contracts: [
          expect.objectContaining({
            functionName: 'balanceOf',
            args: [market],
          }),
          expect.objectContaining({
            functionName: 'totalMarketCap',
            address: market,
          }),
        ],
      }),
    );
    expect(report).toHaveBeenCalledWith(
      expect.objectContaining({
        level: 'critical',
        type: 'solvency-shortfall',
        subject: market,
        details: expect.objectContaining({
          recommendation: expect.stringContaining('GUARDIAN'),
        }),
      }),
    );
  });

  it('RPC 局部或整体失败产生未知告警', async () => {
    await insertMarket();
    const rpc = {
      multicall: vi
        .fn()
        .mockResolvedValueOnce([
          { status: 'failure' },
          { status: 'success', result: 100n },
        ])
        .mockRejectedValueOnce(new Error('RPC 中断')),
    };
    const report = vi.fn<AlertSink>(async () => {});
    for (let run = 0; run < 2; run++) {
      await checkSolvency({ db, chainId, blockNumber: block, rpc, report });
    }
    expect(report).toHaveBeenCalledTimes(2);
    expect(report.mock.calls).toEqual(
      Array(2).fill([
        expect.objectContaining({ type: 'solvency-unknown', subject: market }),
      ]),
    );
  });

  it('跳过奖池已结清的终裁市场', async () => {
    await insertMarket('finalised', 0n);
    const rpc = { multicall: vi.fn() };
    await checkSolvency({
      db,
      chainId,
      blockNumber: block,
      rpc,
      report: vi.fn(),
    });
    expect(rpc.multicall).not.toHaveBeenCalled();
  });

  const governanceCases = [
    [
      'RoleGranted',
      { role: zeroHash, account: oddRoleAccount },
      'governance-role-granted',
    ],
    ['Upgraded', { implementation: oddRoleAccount }, 'governance-upgraded'],
    [
      'AdminChanged',
      { newAdmin: oddRoleAccount },
      'governance-proxy-admin-changed',
    ],
    [
      'OwnershipTransferred',
      { newOwner: oddRoleAccount },
      'governance-proxy-ownership',
    ],
    [
      'DefaultAdminTransferScheduled',
      { newAdmin: oddRoleAccount, acceptSchedule: '123' },
      'governance-admin-transfer',
    ],
    ['Paused', {}, 'governance-paused'],
    ['Unpaused', {}, 'governance-unpaused'],
    ['TradeLimitsSet', {}, 'governance-trade-limits'],
    ['IntegratorConfigSet', {}, 'governance-integrator'],
    ['SetTreasury', {}, 'governance-treasury'],
    ['RouterSet', {}, 'governance-router'],
    ['AdaptorSet', {}, 'governance-adaptor'],
    ['SignerSet', {}, 'governance-signer'],
    ['SetProtocolFeeRate', {}, 'governance-parameters'],
    ['CollateralWhitelist', {}, 'governance-parameters'],
    ['CurveWhitelist', {}, 'governance-parameters'],
  ] as const;

  it('检测索引治理变更、撤销后的改判与应急改判并跳过已处理事件', async () => {
    await db.insert(indexCursor).values({
      chainId,
      controller,
      blockNumber: block,
      blockTimestamp: time,
      headBlock: block,
      lastSuccessAt: now,
    });
    await db.insert(governanceEvents).values(
      governanceCases.map(([eventName, args], logIndex) => ({
        chainId,
        eventName,
        args,
        txHash: hash(10),
        logIndex,
        address:
          eventName === 'OwnershipTransferred'
            ? deployment.addresses.controllerProxyAdmin
            : controller,
        blockNumber: block,
        blockTimestamp: time,
        transactionIndex: 1,
      })),
    );
    await db.insert(governanceEvents).values({
      chainId,
      address: controller,
      eventName: 'RoleGranted',
      args: { role: zeroHash, account: deployment.config.highPriv },
      txHash: hash(15),
      logIndex: 0,
      blockNumber: block,
      blockTimestamp: time,
      transactionIndex: 1,
    });
    await db.insert(resolutions).values(
      (['resolve', 'unresolve', 'resolve', 'emergency'] as const).map(
        (kind, logIndex) => ({
          chainId,
          questionId: hash(7),
          kind,
          previousAnswer: kind === 'unresolve' ? 1n : 0n,
          answer: kind === 'unresolve' ? 0n : 1n,
          txHash: hash(11),
          logIndex,
          blockNumber: block,
          blockTimestamp: time,
          transactionIndex: 2,
        }),
      ),
    );
    const report = vi.fn<AlertSink>(async () => {});
    const rpc = {
      getBlockNumber: vi.fn().mockRejectedValue(new Error('RPC 中断')),
      multicall: vi.fn(),
    };
    const options = {
      db,
      deployment,
      now,
      lastSuccessfulScheduleAt: now,
      report,
      rpc,
    };
    await runMonitoring(options);
    expect(report.mock.calls.map(([entry]) => entry.type)).toEqual(
      expect.arrayContaining([
        ...governanceCases.map(([, , type]) => type),
        'resolution-corrected',
        'resolution-revoked',
        'resolution-emergency',
        'governance-rpc-unknown',
      ]),
    );
    const upgrade = report.mock.calls
      .map(([entry]) => entry)
      .find((entry) => entry.type === 'governance-upgraded');
    expect(upgrade).toMatchObject({
      level: 'critical',
      details: { implementation: oddRoleAccount },
    });
    expect(
      report.mock.calls.filter(
        ([entry]) => entry.type === 'governance-role-granted',
      ),
    ).toHaveLength(1);
    report.mockClear();
    await runMonitoring(options);
    expect(report.mock.calls.map(([entry]) => entry.type)).toEqual([
      'governance-rpc-unknown',
    ]);
  });

  it('按链上状态和首次签名时间检测运营健康异常', async () => {
    const past = new Date(now.getTime() - 60 * 60_000);
    await db.insert(indexCursor).values({
      chainId,
      controller,
      blockNumber: block - 3n,
      blockTimestamp: BigInt(past.getTime() / 1_000),
      headBlock: block,
      lastSuccessAt: past,
    });
    const businessKey = 'open:overdue';
    const sender = deployment.config.hotWallet;
    await db.insert(pendingTx).values({
      businessKey,
      chainId,
      from: sender,
      nonce: 10n,
      status: 'pending',
      updatedAt: now,
    });
    await db.insert(transactionAttempts).values({
      businessKey,
      position: 0,
      hash: hash(12),
      rawTransaction: '0x01',
      signedAt: BigInt(past.getTime()),
      maxFeePerGas: 40n,
      maxPriorityFeePerGas: 1n,
      status: 'broadcast',
      broadcastAt: BigInt(past.getTime()),
    });
    const live = {
      isPaused: true,
      router: oddRoleAccount,
      adaptor: oddRoleAccount,
      owner: oddRoleAccount,
      defaultAdmin: oddRoleAccount,
      pendingDefaultAdmin: [oddRoleAccount, 1_000],
      signer: oddRoleAccount,
      integratorConfig: [oddRoleAccount, 0n],
      tradeLimits: [0n, 1n, 2n],
      balanceOf: 0n,
    };
    const rpc = {
      getBlockNumber: vi.fn(async () => block),
      multicall: vi.fn(
        async ({ contracts }: { contracts: readonly MonitorCall[] }) =>
          contracts.map(({ functionName }) => ({
            status: 'success' as const,
            result: live[functionName as keyof typeof live],
          })),
      ),
    };
    const report = vi.fn<AlertSink>(async () => {});
    await runMonitoring({
      db,
      deployment,
      now,
      lastSuccessfulScheduleAt: past,
      report,
      rpc,
    });
    expect(report.mock.calls.map(([entry]) => entry.type)).toEqual(
      expect.arrayContaining([
        'governance-paused-state',
        'governance-router-state',
        'governance-adaptor-state',
        'governance-proxy-owner-state',
        'governance-default-admin-state',
        'governance-pending-admin-state',
        'governance-signer-state',
        'governance-integrator-state',
        'governance-trade-limits-state',
        'hot-wallet-low-balance',
        'pending-transaction-timeout',
        'indexer-delay',
        'schedule-heartbeat-missing',
      ]),
    );
  });
});
