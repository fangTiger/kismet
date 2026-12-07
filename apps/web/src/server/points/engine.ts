import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lt,
  lte,
  notExists,
  sql,
} from 'drizzle-orm';
import type { Address } from 'viem';
import type { Database } from '../db/client';
import { tryAdvisoryXactLock } from '../db/locks';
import {
  indexCursor,
  invitations,
  markets,
  questions,
  rawEvents,
  resolutions,
  ruleVersions,
  trades,
  xpWeekResults,
  xpWeekSnapshots,
} from '../db/schema';
import { createAlertSink, type AlertSink } from '../monitoring/alerts';
import { calculateWeeklyPoints, type XpScore } from './calculate';
import { readMarketHoldingMovements } from './holdings';
import { predatingInvitationTrade } from './invitations';
import {
  DEFAULT_XP_RULES,
  XP_PAIR_SECONDS,
  XP_SETTLEMENT_GRACE_SECONDS,
  XP_WEEK_SECONDS,
  configuredXpRules,
  makeXpSnapshot,
  timestampDate,
  unixSeconds,
  verifyXpSnapshot,
  weekStart,
  xpChecksum,
  xpRulesSchema,
  type XpRules,
  type XpSnapshot,
} from './rules';
import {
  readSystemAddresses,
  type SystemAddressDeployment,
} from './system-addresses';

class InvalidXpSnapshot extends Error {
  constructor(readonly weekStart: Date) {
    super('积分规则快照缺失或校验失败');
  }
}

const snapshotFilter = (chainId: number, start: Date) =>
  and(
    eq(xpWeekSnapshots.chainId, chainId),
    eq(xpWeekSnapshots.weekStart, start),
  );

function verifiedSnapshot(
  row: typeof xpWeekSnapshots.$inferSelect | undefined,
  start: Date,
) {
  const snapshot =
    row && verifyXpSnapshot(row.config, row.ruleVersion, row.configChecksum);
  if (!snapshot) throw new InvalidXpSnapshot(start);
  return snapshot;
}

async function firstQualifyingWeeks(
  db: Database,
  chainId: number,
  week: Date,
  invitees: readonly Address[],
) {
  const first = new Map<Address, bigint>();
  if (!invitees.length) return first;
  const historical = await db
    .select({
      address: xpWeekResults.address,
      xp: xpWeekResults.xp,
      snapshot: xpWeekSnapshots,
    })
    .from(xpWeekResults)
    .innerJoin(
      xpWeekSnapshots,
      and(
        eq(xpWeekSnapshots.chainId, xpWeekResults.chainId),
        eq(xpWeekSnapshots.weekStart, xpWeekResults.weekStart),
      ),
    )
    .where(
      and(
        eq(xpWeekResults.chainId, chainId),
        inArray(xpWeekResults.address, invitees),
        lt(xpWeekResults.weekStart, week),
        gt(xpWeekResults.xp, 0n),
      ),
    )
    .orderBy(asc(xpWeekResults.weekStart));

  const thresholds = new Map<number, bigint>();
  for (const { address, xp, snapshot } of historical) {
    if (first.has(address)) continue;
    const key = snapshot.weekStart.getTime();
    let threshold = thresholds.get(key);
    if (threshold === undefined) {
      threshold = BigInt(
        verifiedSnapshot(snapshot, snapshot.weekStart).referralThreshold,
      );
      thresholds.set(key, threshold);
    }
    if (xp >= threshold) first.set(address, unixSeconds(snapshot.weekStart));
  }
  return first;
}

async function compute(
  db: Database,
  chainId: number,
  start: bigint,
  indexedBlock: bigint,
  rules: XpSnapshot,
) {
  const end = start + XP_WEEK_SECONDS;
  const [transactions, finals, referrals] = await Promise.all([
    db
      .select()
      .from(trades)
      .where(
        and(
          eq(trades.chainId, chainId),
          lte(trades.blockNumber, indexedBlock),
          lt(trades.blockTimestamp, end + XP_PAIR_SECONDS),
        ),
      )
      .orderBy(
        asc(trades.blockNumber),
        asc(trades.transactionIndex),
        asc(trades.logIndex),
      ),
    db
      .select({ market: markets.market, timestampEnd: questions.timestampEnd })
      .from(resolutions)
      .innerJoin(
        questions,
        and(
          eq(questions.chainId, resolutions.chainId),
          eq(questions.questionId, resolutions.questionId),
        ),
      )
      .innerJoin(
        markets,
        and(
          eq(markets.chainId, questions.chainId),
          eq(markets.questionId, questions.questionId),
        ),
      )
      .where(
        and(
          eq(resolutions.chainId, chainId),
          eq(resolutions.kind, 'finalise'),
          lte(resolutions.blockNumber, indexedBlock),
          gte(resolutions.blockTimestamp, start),
          lt(resolutions.blockTimestamp, end),
        ),
      ),
    db
      .select({ invitee: invitations.invitee, inviter: invitations.inviter })
      .from(invitations)
      .where(
        and(
          eq(invitations.chainId, chainId),
          lte(invitations.bindingBlock, indexedBlock),
          isNull(invitations.invalidatedAt),
          notExists(predatingInvitationTrade(db)),
        ),
      ),
  ]);
  const finalizedMarkets = new Map(
    finals.map(({ market, timestampEnd }) => [market, timestampEnd]),
  );
  const week = timestampDate(start);
  const [movements, first] = await Promise.all([
    readMarketHoldingMovements(
      db,
      chainId,
      [...finalizedMarkets.keys()],
      indexedBlock,
    ),
    firstQualifyingWeeks(
      db,
      chainId,
      week,
      referrals.map(({ invitee }) => invitee),
    ),
  ]);
  return {
    weekStart: week,
    ruleVersion: rules.version,
    results: calculateWeeklyPoints({
      start,
      trades: transactions.map((trade) => ({
        ...trade,
        timestamp: trade.blockTimestamp,
      })),
      movements,
      finalizedMarkets,
      systemAddresses: new Set(rules.systemAddresses),
      rules,
      referrals,
      firstQualifyingWeeks: first,
    }),
  };
}

export function createPointsEngine({
  db,
  deployment,
  wallet,
  report,
  rules = configuredXpRules(),
}: {
  db: Database;
  deployment: SystemAddressDeployment;
  wallet?: Address;
  report?: AlertSink;
  rules?: XpRules;
}) {
  const currentRules = xpRulesSchema.parse(rules);
  const { chainId, addresses } = deployment;
  const readCursor = async (connection: Database) => {
    const [cursor] = await connection
      .select()
      .from(indexCursor)
      .where(eq(indexCursor.chainId, chainId));
    if (
      cursor &&
      addresses.controller &&
      cursor.controller.toLowerCase() !== addresses.controller.toLowerCase()
    ) {
      throw new Error('数据库游标已绑定同链的另一套合约部署');
    }
    return cursor;
  };

  async function registerRules(connection: Database) {
    const versions =
      currentRules.version === DEFAULT_XP_RULES.version
        ? [currentRules]
        : [DEFAULT_XP_RULES, currentRules];
    await connection
      .insert(ruleVersions)
      .values(
        versions.map((rule) => ({
          version: rule.version,
          config: rule,
          effectiveAt: new Date(rule.effectiveAt),
        })),
      )
      .onConflictDoNothing();
    // 一旦登记，调整参数应启用新规则版本，避免回补空周时发生歧义。
    const registered = await connection
      .select()
      .from(ruleVersions)
      .where(
        inArray(
          ruleVersions.version,
          versions.map(({ version }) => version),
        ),
      );
    for (const row of registered) {
      const expected = versions.find(({ version }) => version === row.version);
      if (
        JSON.stringify(xpRulesSchema.parse(row.config)) !==
        JSON.stringify(expected)
      )
        throw new Error('已登记的积分规则版本与配置不一致');
    }
  }

  async function rulesAt(connection: Database, date: Date) {
    const [row] = await connection
      .select({ config: ruleVersions.config })
      .from(ruleVersions)
      .where(lte(ruleVersions.effectiveAt, date))
      .orderBy(
        desc(ruleVersions.effectiveAt),
        desc(ruleVersions.createdAt),
        desc(ruleVersions.version),
      )
      .limit(1);
    return row ? xpRulesSchema.parse(row.config) : DEFAULT_XP_RULES;
  }

  function effectiveRules(connection: Database, now: Date) {
    return new Date(currentRules.effectiveAt) <= now
      ? currentRules
      : rulesAt(connection, now);
  }

  async function reportSnapshot(error: unknown): Promise<void> {
    if (!(error instanceof InvalidXpSnapshot)) return;
    await (report ?? createAlertSink(db))({
      type: 'xp-invalid-snapshot',
      level: 'critical',
      subject: `${chainId}:${error.weekStart.toISOString()}`,
      details: { message: error.message },
    });
  }

  async function settleOne(
    start: bigint,
    replay: boolean,
    deadline = Infinity,
  ) {
    const date = timestampDate(start);
    try {
      return await db.transaction(
        async (tx) => {
          if (!(await tryAdvisoryXactLock(tx, `xp-week:${chainId}:${start}`)))
            return undefined;
          const filter = snapshotFilter(chainId, date);
          const [existing] = await tx
            .select()
            .from(xpWeekSnapshots)
            .where(filter);
          if (!replay && existing) return date;
          const cursor = await readCursor(tx);
          if (
            !replay &&
            (cursor?.blockTimestamp == null ||
              cursor.blockTimestamp <=
                start + XP_WEEK_SECONDS + XP_SETTLEMENT_GRACE_SECONDS)
          )
            return undefined;

          const indexedBlock = replay
            ? existing?.indexedBlock
            : cursor?.blockNumber;
          const snapshot = replay
            ? verifiedSnapshot(existing, date)
            : makeXpSnapshot(
                await rulesAt(tx, date),
                await readSystemAddresses(tx, deployment, {
                  wallet,
                  blockNumber: indexedBlock,
                }),
              );
          if (indexedBlock === undefined) throw new InvalidXpSnapshot(date);
          const result = await compute(
            tx,
            chainId,
            start,
            indexedBlock,
            snapshot,
          );
          if (Date.now() >= deadline) return undefined;
          if (!existing)
            await tx.insert(xpWeekSnapshots).values({
              chainId,
              weekStart: date,
              ruleVersion: snapshot.version,
              config: snapshot,
              configChecksum: xpChecksum(snapshot),
              indexedBlock,
            });
          await tx
            .delete(xpWeekResults)
            .where(
              and(
                eq(xpWeekResults.chainId, chainId),
                eq(xpWeekResults.weekStart, date),
              ),
            );
          const values = [...result.results].map(([address, score]) => ({
            chainId,
            weekStart: date,
            address,
            ...score,
          }));
          for (let offset = 0; offset < values.length; offset += 500) {
            await tx
              .insert(xpWeekResults)
              .values(values.slice(offset, offset + 500));
          }
          return date;
        },
        { isolationLevel: 'repeatable read' },
      );
    } catch (error) {
      await reportSnapshot(error);
      throw error;
    }
  }

  return {
    currentRules,
    async activeRules(now = new Date()) {
      return effectiveRules(db, now);
    },
    async estimateCurrentWeek(now = new Date()) {
      const start = weekStart(unixSeconds(now));
      return db.transaction(
        async (tx) => {
          const applicableRules = await effectiveRules(tx, now);
          const cursor = await readCursor(tx);
          if (!cursor)
            return {
              weekStart: timestampDate(start),
              ruleVersion: applicableRules.version,
              results: new Map<Address, XpScore>(),
            };
          return compute(
            tx,
            chainId,
            start,
            cursor.blockNumber,
            makeXpSnapshot(
              applicableRules,
              await readSystemAddresses(tx, deployment, {
                wallet,
                blockNumber: cursor.blockNumber,
              }),
            ),
          );
        },
        { isolationLevel: 'repeatable read' },
      );
    },
    async settlePendingWeeks({
      deadline = Infinity,
    }: { deadline?: number } = {}) {
      const cursor = await readCursor(db);
      if (cursor?.blockTimestamp == null || Date.now() >= deadline) return [];
      const [startRow] = await db
        .select({
          first: sql<string | null>`least(
          (select min(${rawEvents.blockTimestamp}) from ${rawEvents} where ${rawEvents.chainId} = ${chainId}),
          (select min(${trades.blockTimestamp}) from ${trades} where ${trades.chainId} = ${chainId})
        )`,
        })
        .from(sql`(select 1) as anchor`);
      if (startRow.first === null) return [];
      const start = weekStart(BigInt(startRow.first));
      const settled = await db
        .select({ start: xpWeekSnapshots.weekStart })
        .from(xpWeekSnapshots)
        .where(eq(xpWeekSnapshots.chainId, chainId));
      const alreadySettled = new Set(
        settled.map(({ start }) => unixSeconds(start)),
      );
      const completed: Date[] = [];
      let registered = false;
      for (
        let next = start;
        cursor.blockTimestamp >
          next + XP_WEEK_SECONDS + XP_SETTLEMENT_GRACE_SECONDS &&
        Date.now() < deadline;
        next += XP_WEEK_SECONDS
      ) {
        if (alreadySettled.has(next)) continue;
        if (!registered) {
          await registerRules(db);
          registered = true;
        }
        const finished = await settleOne(next, false, deadline);
        // 更早的周未能提交时，后续周须等待其邀请门槛结果。
        if (!finished) break;
        completed.push(finished);
      }
      return completed;
    },
    async recomputeWeek(date: Date) {
      const timestamp = unixSeconds(date);
      if (date.getTime() % 1_000 !== 0 || timestamp !== weekStart(timestamp))
        throw new RangeError('积分周起点必须为 UTC 周四 00:00');
      return settleOne(timestamp, true);
    },
  };
}
