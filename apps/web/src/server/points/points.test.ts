import { blitzDeployment, getDeployment } from 'kismet-sdk';
import {
  encodeEventTopics,
  pad,
  parseAbi,
  toHex,
  zeroAddress,
  type Address,
} from 'viem';
import { describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { createTestDb } from '../db/testing';
import {
  indexCursor,
  blitzEvents,
  blitzIndexCursor,
  blitzPositions,
  blitzRounds,
  inviteCodes,
  invitations,
  markets,
  questions,
  rawEvents,
  resolutions,
  trades,
  xpWeekResults,
  xpWeekSnapshots,
} from '../db/schema';
import { calculateWeeklyPoints, type XpTrade } from './calculate';
import { createPointsEngine } from './engine';
import { readHoldingCosts, type HoldingMovement } from './holdings';
import { invalidatePredatingInvitations } from './invitations';
import {
  configuredXpRules,
  DEFAULT_XP_RULES,
  verifyXpSnapshot,
  XP_WEEK_SECONDS,
  weekStart,
} from './rules';
import { readSystemAddresses } from './system-addresses';

vi.setConfig({ testTimeout: 30_000 });

const deployment = getDeployment('release');
const chainId = deployment.chainId;
const week = BigInt(Date.parse('2026-12-03T00:00:00Z') / 1_000);
const weekEnd = week + XP_WEEK_SECONDS;
const user = '0x1000000000000000000000000000000000000000' as const;
const other = '0x2000000000000000000000000000000000000000' as const;
const third = '0x3000000000000000000000000000000000000000' as const;
const market = '0x4000000000000000000000000000000000000000' as const;
const system = '0x5000000000000000000000000000000000000000' as const;
const usdc = 1_000_000n;

function trade(
  timestamp: bigint,
  side: XpTrade['side'],
  otAmount: bigint,
  values: Partial<XpTrade> = {},
): XpTrade {
  return {
    timestamp,
    side,
    otAmount,
    tokenId: 1n,
    user,
    market,
    protocolFee: 0n,
    integratorFee: 0n,
    collateralAmount: 100n * usdc,
    ...values,
  };
}

function movement(
  timestamp: bigint,
  amount: bigint,
  cost = 0n,
  owner: Address = user,
): HoldingMovement {
  return { timestamp, owner, market, tokenId: 1n, amount, cost };
}

function points(
  values: Partial<Parameters<typeof calculateWeeklyPoints>[0]> = {},
) {
  return calculateWeeklyPoints({
    start: week,
    trades: [],
    movements: [],
    finalizedMarkets: new Map(),
    systemAddresses: new Set([system]),
    rules: DEFAULT_XP_RULES,
    referrals: [],
    firstQualifyingWeeks: new Map(),
    ...values,
  });
}

describe('周 XP 算法', () => {
  it('Blitz 只计本周有效轮的最大单结果，独立封顶并计入推荐基数', () => {
    const rules = configuredXpRules({});
    expect(rules).toMatchObject({
      version: 'xp-v2-blitz',
      blitzWeight: '1',
      blitzCap: '500000000',
    });
    const settled = {
      user,
      close: week + 60n,
      stakes: [45n * usdc, 3n * usdc, 2n * usdc] as const,
      status: 'settled' as const,
    };
    const blitzPositions = [
      ...Array.from({ length: 12 }, (_, index) => ({
        ...settled,
        close: settled.close + BigInt(index) * 60n,
      })),
      { ...settled, user: third, close: week },
      { ...settled, user: third, status: 'refundable' as const },
      { ...settled, user: third, status: 'pending' as const },
      { ...settled, user: third, close: weekEnd },
      { ...settled, user: third, close: week - 1n },
      { ...settled, user: system },
    ];
    const result = points({
      trades: [trade(week, 'buy', 1n)],
      rules: { ...rules, volumeCap: '40000000' },
      blitzPositions,
      referrals: [{ invitee: user, inviter: other }],
      firstQualifyingWeeks: new Map([[user, week - XP_WEEK_SECONDS]]),
    });
    expect(result.get(user)).toMatchObject({
      volume: 40n * usdc,
      blitzXp: 500n,
      xp: 540n,
    });
    expect(result.get(other)?.referralXp).toBe(54n);
    expect(result.get(third)?.blitzXp).toBe(45n);
    expect(result.has(system)).toBe(false);
  });

  it('XP_RULES 可独立调整 Blitz 权重与计分额上限', () => {
    const rules = configuredXpRules({
      XP_RULES: JSON.stringify({
        ...DEFAULT_XP_RULES,
        version: 'test-blitz-xp',
        blitzWeight: '3',
        blitzCap: '15500000',
      }),
    });
    const result = points({
      rules,
      blitzPositions: [
        {
          user,
          close: week,
          stakes: [20n * usdc, 0n, 0n],
          status: 'settled',
        },
      ],
    });
    expect(result.get(user)?.blitzXp).toBe(46n);
  });

  it('按原样校验已结算的 xp-v1 JSONB 快照', () => {
    const historical = {
      ...DEFAULT_XP_RULES,
      systemAddresses: [],
      pairSeconds: 600,
      minHoldingSeconds: 3600,
      weekSeconds: 604800,
      settlementGraceSeconds: 3600,
      referralWeeks: 8,
    };
    const reordered = Object.fromEntries(Object.entries(historical).reverse());
    const checksum =
      '0x13e753744490af44318dd2f460b5f1f035ed0a885b321eb984375fd44207e5c1';
    expect(verifyXpSnapshot(reordered, 'xp-v1', checksum)).toEqual(historical);
    expect(
      verifyXpSnapshot(
        {
          ...historical,
          blitzWeight: '1',
          blitzCap: '500000000',
        },
        'xp-v1',
        checksum,
      ),
    ).toBeUndefined();
  });

  it('按 UTC 周四半开区间分周', () => {
    expect(weekStart(week - 1n)).toBe(week - XP_WEEK_SECONDS);
    expect(weekStart(week)).toBe(week);
    expect(weekStart(weekEnd - 1n)).toBe(week);
    expect(weekStart(weekEnd)).toBe(weekEnd);
  });

  it('完整抵消 5 分钟往返，部分抵消买入净额且卖出回款已扣费', () => {
    expect(
      points({
        trades: [trade(week, 'buy', 100n), trade(week + 300n, 'sell', 100n)],
      }).get(user)?.volume ?? 0n,
    ).toBe(0n);
    const partial = points({
      trades: [
        trade(week, 'buy', 100n, {
          collateralAmount: 105n * usdc,
          protocolFee: 2n * usdc,
          integratorFee: 3n * usdc,
        }),
        trade(week + 480n, 'sell', 40n),
        trade(week + 1_200n, 'sell', 60n, {
          collateralAmount: 7n * usdc,
          protocolFee: usdc,
        }),
      ],
    });
    expect(partial.get(user)?.volume).toBe(67n * usdc);
  });

  it('同一笔买入分多次配对时按总配对数量扣除最小单位金额', () => {
    const result = points({
      trades: [
        trade(week, 'buy', 4n, { collateralAmount: 2n }),
        trade(week + 1n, 'sell', 1n),
        trade(week + 2n, 'sell', 1n),
      ],
    });
    expect(result.get(user)?.volume).toBe(1n);
  });

  it('在原始时序内 FIFO，跨周成对抵消，按地址市场先抵消后封顶', () => {
    const trades = [
      trade(weekEnd - 700n, 'buy', 10n, { collateralAmount: 60n * usdc }),
      trade(weekEnd - 300n, 'buy', 10n, { collateralAmount: 20n * usdc }),
      trade(weekEnd - 200n, 'sell', 10n),
      trade(weekEnd + 300n, 'sell', 10n),
      trade(weekEnd + 301n, 'sell', 1n, {
        tokenId: 2n,
        collateralAmount: 5n * usdc,
      }),
      trade(weekEnd - 10n, 'buy', 10n, {
        tokenId: 2n,
        collateralAmount: 80n * usdc,
      }),
    ].sort((a, b) => Number(a.timestamp - b.timestamp));
    const rules = { ...DEFAULT_XP_RULES, volumeCap: '50000000' };
    expect(points({ trades, rules }).get(user)?.volume).toBe(50n * usdc);
    expect(
      points({ start: weekEnd, trades, rules }).get(user)?.volume ?? 0n,
    ).toBe(0n);
  });

  it('逐批拆分持有成本并保留舍入余数，截止前不足 1 小时不计', () => {
    const start = week - 100_000n;
    const end = start + 120n * 3_600n;
    const result = points({
      movements: [
        movement(start, 10n, 100n * usdc + 2n),
        movement(start + 48n * 3_600n, -4n),
        movement(end - 600n, 3n, 1_000n * usdc, other),
      ],
      finalizedMarkets: new Map([[market, end]]),
    });
    expect(result.get(user)?.holdingScore).toBe(
      (40_000_000n * 172_800n) / XP_WEEK_SECONDS +
        (60_000_002n * 432_000n) / XP_WEEK_SECONDS,
    );
    expect(result.get(other)?.holdingScore ?? 0n).toBe(0n);
  });

  it('转入成本为零，提前清仓仍计分，限制批次时长和市场总额，排除系统地址', () => {
    const start = week - XP_WEEK_SECONDS * 2n;
    const movements = [
      movement(start, 3n, 100n * usdc),
      movement(start, 4n, 1_000n * usdc, system),
      movement(start + 3_600n, -3n),
      movement(start + 3_600n, 3n, 0n, other),
      movement(start + 3_600n, 3n, 70n * usdc),
    ];
    const finalizedMarkets = new Map<Address, bigint>([[market, week]]);
    expect(
      points({ movements, finalizedMarkets }).get(user)?.holdingScore,
    ).toBe(70_595_238n);
    const capped = points({
      movements,
      finalizedMarkets,
      rules: { ...DEFAULT_XP_RULES, holdingCap: '60000000' },
    });
    expect(capped.get(user)?.holdingScore).toBe(60_000_000n);
    expect(capped.has(other)).toBe(false);
    expect(capped.has(system)).toBe(false);
    expect(points({ movements }).size).toBe(0);
  });

  it('过截止点的转出不会再拆分当前周已结束的批次', () => {
    const end = week + 10_000n;
    const result = points({
      movements: [movement(end - 345_600n, 2n, 2n), movement(end + 60n, -1n)],
      finalizedMarkets: new Map([[market, end]]),
    });
    expect(result.get(user)?.holdingScore).toBe(1n);
  });

  it('总 XP 合并权重后向下取整，邀请从门槛周下一周起，最多八周且不传给上级', () => {
    const currentTrades = [
      trade(week, 'buy', 1n, { user, collateralAmount: 65n * usdc + 800_000n }),
      trade(week, 'buy', 1n, { user: other, collateralAmount: 190n * usdc }),
    ];
    const rules = {
      ...DEFAULT_XP_RULES,
      volumeWeight: '2',
      holdingWeight: '3',
      referralCap: '20',
    };
    const referrals = [
      { invitee: user, inviter: other },
      { invitee: other, inviter: third },
    ] as const;
    const getResult = (
      firstWeek: bigint | undefined,
      otherFirstWeek: bigint | undefined,
    ) =>
      points({
        trades: currentTrades,
        rules,
        referrals,
        firstQualifyingWeeks: new Map([
          ...(firstWeek === undefined ? [] : [[user, firstWeek] as const]),
          ...(otherFirstWeek === undefined
            ? []
            : [[other, otherFirstWeek] as const]),
        ]),
      });
    expect(getResult(undefined, undefined).get(user)?.xp).toBe(131n);
    expect(getResult(undefined, undefined).get(other)?.referralXp).toBe(0n);
    expect(getResult(week, undefined).get(other)?.referralXp).toBe(0n);
    expect(
      getResult(week - XP_WEEK_SECONDS, undefined).get(other)?.referralXp,
    ).toBe(13n);
    expect(
      getResult(week - 8n * XP_WEEK_SECONDS, week - XP_WEEK_SECONDS).get(other)
        ?.referralXp,
    ).toBe(13n);
    expect(
      getResult(week - 8n * XP_WEEK_SECONDS, week - XP_WEEK_SECONDS).get(third)
        ?.referralXp,
    ).toBe(20n);
    expect(
      getResult(week - 9n * XP_WEEK_SECONDS, undefined).get(other)?.referralXp,
    ).toBe(0n);
  });
});

const mintAbi = parseAbi([
  'event Transfer(address caller, address indexed sender, address indexed receiver, uint256 indexed id, uint256 amount)',
]);

function rawTransfer(
  txHash: `0x${string}`,
  from: Address,
  to: Address,
  amount: bigint,
  blockNumber: bigint,
  logIndex = 0,
) {
  return {
    chainId,
    txHash,
    logIndex,
    blockNumber,
    transactionIndex: 0,
    blockTimestamp: week + blockNumber,
    address: market,
    topics: encodeEventTopics({
      abi: mintAbi,
      eventName: 'Transfer',
      args: { sender: from, receiver: to, id: 1n },
    }) as readonly `0x${string}`[],
    data: `${pad(deployment.addresses.router, { size: 32 })}${toHex(amount, { size: 32 }).slice(2)}` as const,
  };
}

function storedTrade(
  txHash: `0x${string}`,
  blockNumber: bigint,
  blockTimestamp: bigint,
  owner: Address = user,
) {
  return {
    chainId,
    txHash,
    logIndex: 1,
    blockNumber,
    transactionIndex: 0,
    blockTimestamp,
    market,
    tokenId: 1n,
    user: owner,
    side: 'buy' as const,
    collateralAmount: 100n * usdc,
    protocolFee: 0n,
    integratorFee: 0n,
    otAmount: 10n,
  };
}

describe('周结算与索引记录', () => {
  it('系统地址包含 Blitz 部署清单的所有指定角色', async () => {
    const fixture = await createTestDb();
    try {
      const addresses = await readSystemAddresses(fixture.db, deployment, {
        blitz: blitzDeployment,
      });
      for (const address of [
        blitzDeployment.addresses.blitz,
        blitzDeployment.config.initialSigner,
        blitzDeployment.config.guardian,
        blitzDeployment.config.protocolTreasury,
        blitzDeployment.config.integrator,
      ])
        expect(addresses.has(address.toLowerCase() as Address)).toBe(true);
    } finally {
      await fixture.close();
    }
  });

  it('独立游标覆盖宽限后结算，重算读取更新的作废状态并剔除轮换签名者', async () => {
    const fixture = await createTestDb();
    try {
      const { db } = fixture;
      const date = new Date(Number(week) * 1000);
      const endOfGrace = weekEnd + 3_600n;
      const domain = {
        chainId,
        verifyingContract:
          blitzDeployment.addresses.blitz.toLowerCase() as Address,
      };
      const settledRound = {
        ...domain,
        roundId: 1n,
        close: weekEnd - 60n,
        status: 'settled' as const,
        total: 50n * usdc,
        stake0: 35n * usdc,
        stake1: 15n * usdc,
        winnerMask: 1,
      };
      await db.insert(blitzRounds).values([
        settledRound,
        {
          ...settledRound,
          roundId: 2n,
          status: 'refundable',
          voidReason: 0,
          winnerMask: 0,
        },
      ]);
      await db.insert(blitzPositions).values([
        { ...domain, roundId: 1n, user, stake0: 30n * usdc },
        { ...domain, roundId: 1n, user: other, stake0: 5n * usdc },
        { ...domain, roundId: 1n, user: third, stake1: 15n * usdc },
        { ...domain, roundId: 2n, user, stake0: 50n * usdc },
      ]);
      const blockHash = toHex(6n, { size: 32 });
      await db.insert(blitzEvents).values({
        ...domain,
        blockHash,
        txHash: toHex(1n, { size: 32 }),
        blockNumber: 6n,
        blockTimestamp: week + 120n,
        logIndex: 0,
        transactionIndex: 0,
        data: '0x',
        topics: [],
        eventName: 'SignerRotated',
        args: {
          previousSigner: blitzDeployment.config.initialSigner,
          newSigner: other,
        },
      });
      const engine = createPointsEngine({
        db,
        deployment,
        blitz: blitzDeployment,
      });
      const preview = await engine.estimateCurrentWeek(date);
      expect(preview.results.get(user)).toMatchObject({
        blitzXp: 30n,
        xp: 30n,
      });
      expect(preview.results.get(third)?.blitzXp).toBe(15n);
      expect(preview.results.has(other)).toBe(false);
      await db.insert(indexCursor).values({
        chainId,
        controller: deployment.addresses.controller,
        blockTimestamp: endOfGrace + 1n,
        blockNumber: 8n,
        headBlock: 8n,
      });
      await db.insert(blitzIndexCursor).values({
        ...domain,
        blockNumber: 7n,
        blockTimestamp: endOfGrace,
        blockHash,
      });
      await expect(engine.settlePendingWeeks()).resolves.toEqual([]);
      await db.update(blitzIndexCursor).set({
        blockNumber: 9n,
        blockTimestamp: endOfGrace + 1n,
      });
      await expect(engine.settlePendingWeeks()).resolves.toEqual([date]);
      const scores = await db.select().from(xpWeekResults);
      expect(scores).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ address: user, blitzXp: 30n, xp: 30n }),
          expect.objectContaining({ address: third, blitzXp: 15n, xp: 15n }),
        ]),
      );
      const [snapshot] = await db.select().from(xpWeekSnapshots);
      const replacement = createPointsEngine({
        db,
        deployment,
        blitz: { ...blitzDeployment, addresses: { blitz: market } },
      });
      await replacement.recomputeWeek(date);
      expect(await db.select().from(xpWeekResults)).toEqual(scores);

      await db
        .update(blitzRounds)
        .set({
          status: 'refundable',
          voidedAt: endOfGrace + 60n,
          voidReason: 3,
          winnerMask: 0,
        })
        .where(eq(blitzRounds.roundId, 1n));
      expect((await engine.estimateCurrentWeek(date)).results.size).toBe(0);
      await replacement.recomputeWeek(date);
      expect(await db.select().from(xpWeekResults)).toEqual([]);
      expect(await db.select().from(xpWeekSnapshots)).toEqual([snapshot]);
    } finally {
      await fixture.close();
    }
  });

  it('只在严格越过宽限后补跑所有周，按快照恢复并对错误校验和告警', async () => {
    const fixture = await createTestDb();
    try {
      const { db } = fixture;
      const txHash = toHex(1n, { size: 32 });
      await db.insert(trades).values(storedTrade(txHash, 1n, week + 1n));
      await db.insert(indexCursor).values({
        chainId,
        controller: deployment.addresses.controller,
        blockTimestamp: weekEnd + 3_600n,
        blockNumber: 5n,
        headBlock: 5n,
      });
      const alerts: string[] = [];
      const report = async ({ type }: { type: string }) => {
        alerts.push(type);
      };
      const engine = createPointsEngine({
        db,
        deployment,
        report,
        rules: DEFAULT_XP_RULES,
      });
      const date = new Date(Number(week) * 1_000);
      expect(
        (await engine.estimateCurrentWeek(date)).results.get(user)?.xp,
      ).toBe(100n);
      await expect(engine.settlePendingWeeks()).resolves.toEqual([]);
      await db
        .update(indexCursor)
        .set({ blockTimestamp: weekEnd + 3_601n + XP_WEEK_SECONDS * 2n });
      await expect(engine.settlePendingWeeks()).resolves.toHaveLength(3);
      await expect(engine.settlePendingWeeks()).resolves.toEqual([]);
      const [initial] = await db.select().from(xpWeekResults);
      expect(initial.xp).toBe(100n);
      const initialSnapshots = await db.select().from(xpWeekSnapshots);
      const round = {
        chainId,
        verifyingContract:
          blitzDeployment.addresses.blitz.toLowerCase() as Address,
        roundId: 3n,
        close: weekEnd - 60n,
      };
      await db.insert(blitzRounds).values({
        ...round,
        total: 35n * usdc,
        stake0: 30n * usdc,
        stake1: 5n * usdc,
        winnerMask: 1,
        status: 'settled',
      });
      await db.insert(blitzPositions).values({
        chainId,
        verifyingContract: round.verifyingContract,
        roundId: round.roundId,
        user,
        stake0: 30n * usdc,
      });
      const updated = createPointsEngine({
        db,
        deployment,
        report,
        rules: {
          ...configuredXpRules({}),
          version: 'test-blitz-rules',
          volumeWeight: '3',
        },
      });
      expect(
        (await updated.estimateCurrentWeek(date)).results.get(user)?.xp,
      ).toBe(330n);
      await updated.recomputeWeek(date);
      expect(await db.select().from(xpWeekResults)).toEqual([initial]);
      expect(await db.select().from(xpWeekSnapshots)).toEqual(initialSnapshots);
      await db
        .update(xpWeekSnapshots)
        .set({ configChecksum: toHex(0n, { size: 32 }) })
        .where(
          and(
            eq(xpWeekSnapshots.chainId, chainId),
            eq(xpWeekSnapshots.weekStart, date),
          ),
        );
      await expect(updated.recomputeWeek(date)).rejects.toThrow('积分规则快照');
      await expect(
        updated.recomputeWeek(
          new Date(Number(weekEnd + XP_WEEK_SECONDS * 3n) * 1_000),
        ),
      ).rejects.toThrow('积分规则快照');
      expect(alerts).toEqual(['xp-invalid-snapshot', 'xp-invalid-snapshot']);
      expect(await db.select().from(xpWeekResults)).toEqual([initial]);
      await db.update(indexCursor).set({
        controller: getDeployment('drill').addresses.controller,
      });
      await expect(updated.estimateCurrentWeek(date)).rejects.toThrow(
        '另一套合约部署',
      );
      await expect(updated.settlePendingWeeks()).rejects.toThrow(
        '另一套合约部署',
      );
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it('使用原始 OT 转账计算 FIFO 剩余成本，匹配买入铸币并保留零成本转入', async () => {
    const fixture = await createTestDb();
    try {
      const { db } = fixture;
      const buyHash = toHex(1n, { size: 32 });
      await db.insert(trades).values(storedTrade(buyHash, 1n, week + 1n));
      await db
        .insert(rawEvents)
        .values([
          rawTransfer(buyHash, zeroAddress, user, 10n, 1n),
          rawTransfer(toHex(2n, { size: 32 }), user, other, 4n, 2n),
          rawTransfer(toHex(3n, { size: 32 }), other, user, 4n, 3n),
        ]);
      await expect(readHoldingCosts(db, chainId, user)).resolves.toEqual(
        new Map([[`${market}:1`, 60n * usdc]]),
      );
      await expect(readHoldingCosts(db, chainId, other)).resolves.toEqual(
        new Map(),
      );
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it('按各周快照认定首次门槛，回补顺序使邀请加成仅在下一周出现', async () => {
    const fixture = await createTestDb();
    try {
      const { db } = fixture;
      await db
        .insert(inviteCodes)
        .values({ chainId, code: 'invite', owner: third });
      await db.insert(invitations).values([
        {
          chainId,
          invitee: user,
          inviter: third,
          code: 'invite',
          bindingBlock: 1n,
          signature: '0x01',
        },
        {
          chainId,
          invitee: other,
          inviter: third,
          code: 'invite',
          bindingBlock: 1n,
          signature: '0x02',
        },
      ]);
      await db.insert(trades).values([
        storedTrade(toHex(1n, { size: 32 }), 2n, week + 1n),
        {
          ...storedTrade(toHex(2n, { size: 32 }), 3n, week + 2n, other),
          collateralAmount: 99n * usdc,
        },
        storedTrade(toHex(3n, { size: 32 }), 4n, weekEnd + 1n),
        {
          ...storedTrade(toHex(4n, { size: 32 }), 5n, weekEnd + 2n, other),
          collateralAmount: 200n * usdc,
        },
      ]);
      await db.insert(indexCursor).values({
        chainId,
        controller: deployment.addresses.controller,
        blockTimestamp: weekEnd + XP_WEEK_SECONDS + 3_601n,
        blockNumber: 10n,
        headBlock: 10n,
      });
      const nextWeekDate = new Date(Number(weekEnd) * 1_000);
      const engine = createPointsEngine({
        db,
        deployment,
        rules: {
          ...DEFAULT_XP_RULES,
          version: 'xp-v2',
          effectiveAt: nextWeekDate.toISOString(),
          referralThreshold: '500',
        },
      });
      await expect(engine.settlePendingWeeks()).resolves.toHaveLength(2);
      await expect(
        engine.activeRules(new Date(Number(week) * 1_000)),
      ).resolves.toMatchObject({
        version: 'xp-v1',
      });
      await expect(engine.activeRules(nextWeekDate)).resolves.toMatchObject({
        version: 'xp-v2',
      });
      const rows = await db
        .select()
        .from(xpWeekResults)
        .where(
          and(
            eq(xpWeekResults.chainId, chainId),
            eq(xpWeekResults.address, third),
          ),
        );
      expect(rows).toMatchObject([
        { weekStart: nextWeekDate, xp: 0n, referralXp: 10n },
      ]);
      const snapshots = await db.select().from(xpWeekSnapshots);
      expect(snapshots).toMatchObject([
        { ruleVersion: 'xp-v1' },
        { ruleVersion: 'xp-v2' },
      ]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it('仅有本周正常终裁的市场计入持有分', async () => {
    const fixture = await createTestDb();
    try {
      const { db } = fixture;
      const cutoff = week + 172_801n;
      const normalQuestion = toHex(1n, { size: 32 });
      const timeoutQuestion = toHex(2n, { size: 32 });
      const timeoutMarket = '0x6000000000000000000000000000000000000000';
      for (const [questionId, marketAddress, status] of [
        [normalQuestion, market, 'finalised'],
        [timeoutQuestion, timeoutMarket, 'timeout'],
      ] as const) {
        await db.insert(questions).values({
          chainId,
          questionId,
          oracle: user,
          creator: user,
          title: '持有分测试',
          timestampEnd: cutoff,
          ancillaryData: '0x',
          status,
        });
        await db.insert(markets).values({
          chainId,
          market: marketAddress,
          questionId,
          collateral: deployment.config.collateral,
          curve: deployment.addresses.curve,
          timestampStart: week,
        });
        const kind = status === 'finalised' ? 'finalise' : 'timeout';
        await db.insert(resolutions).values({
          chainId,
          questionId,
          kind,
          previousAnswer: 1n,
          answer: 1n,
          blockNumber: 3n,
          blockTimestamp: cutoff + 1n,
          txHash: questionId,
          transactionIndex: 0,
          logIndex: 2,
        });
      }
      const normalBuy = toHex(3n, { size: 32 });
      const timeoutBuy = toHex(4n, { size: 32 });
      await db
        .insert(trades)
        .values([
          storedTrade(normalBuy, 1n, week + 1n),
          { ...storedTrade(timeoutBuy, 1n, week + 1n), market: timeoutMarket },
        ]);
      await db.insert(rawEvents).values([
        rawTransfer(normalBuy, zeroAddress, user, 10n, 1n),
        {
          ...rawTransfer(timeoutBuy, zeroAddress, user, 10n, 1n),
          address: timeoutMarket,
        },
      ]);
      await db.insert(indexCursor).values({
        chainId,
        controller: deployment.addresses.controller,
        blockTimestamp: cutoff + 1n,
        blockNumber: 3n,
        headBlock: 3n,
      });
      const engine = createPointsEngine({ db, deployment });
      const preview = await engine.estimateCurrentWeek(
        new Date(Number(week) * 1_000),
      );
      expect(preview.results.get(user)).toMatchObject({
        volume: 200n * usdc,
        holdingScore: (100n * usdc * 172_800n) / XP_WEEK_SECONDS,
        xp: 257n,
      });
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it('绑定之前或同块的成交作废，绑定之后才成交的关系保留', async () => {
    const fixture = await createTestDb();
    try {
      const { db } = fixture;
      await db
        .insert(inviteCodes)
        .values({ chainId, code: 'invite', owner: third });
      await db.insert(invitations).values([
        {
          chainId,
          invitee: user,
          inviter: third,
          code: 'invite',
          bindingBlock: 10n,
          signature: '0x01',
        },
        {
          chainId,
          invitee: other,
          inviter: third,
          code: 'invite',
          bindingBlock: 9n,
          signature: '0x02',
        },
      ]);
      await db
        .insert(trades)
        .values([
          storedTrade(toHex(1n, { size: 32 }), 10n, week + 10n, user),
          storedTrade(toHex(2n, { size: 32 }), 10n, week + 10n, other),
        ]);
      await db.transaction((tx) => invalidatePredatingInvitations(tx, chainId));
      const rows = await db.select().from(invitations);
      expect(
        rows.find((row) => row.invitee === user)?.invalidatedAt,
      ).toBeInstanceOf(Date);
      expect(
        rows.find((row) => row.invitee === other)?.invalidatedAt,
      ).toBeNull();
    } finally {
      await fixture.close();
    }
  }, 15_000);
});
