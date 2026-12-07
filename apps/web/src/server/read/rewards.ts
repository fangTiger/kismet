import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { ReadQuery, ReadResponse } from 'kismet-api';
import { fromUnixSeconds, toUnixSeconds, type Deployment } from 'kismet-sdk';
import type { Address } from 'viem';
import { ApiError } from '../api/http';
import type { Database } from '../db/client';
import { xpWeekResults, xpWeekSnapshots } from '../db/schema';
import { createPointsEngine } from '../points/engine';
import { weekStart, XP_RULE_NOTICE } from '../points/rules';

type Points = {
  volume: bigint;
  holdingScore: bigint;
  xp: bigint;
  referralXp: bigint;
};
type Ranks = { address: Address; xp: bigint; referralXp: bigint };
const emptyPoints: Points = {
  volume: 0n,
  holdingScore: 0n,
  xp: 0n,
  referralXp: 0n,
};

function asWeek(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function weekDate(now: Date): Date {
  return fromUnixSeconds(weekStart(toUnixSeconds(now)));
}

function pointsTotal({ xp, referralXp }: Pick<Points, 'xp' | 'referralXp'>) {
  return xp + referralXp;
}

function rankEntries(rows: Ranks[]): ReadResponse<'leaderboard'>['entries'] {
  return rows.map(({ address, xp, referralXp }, index) => ({
    rank: index + 1,
    address: `${address.slice(0, 6).toLowerCase()}…${address.slice(-4).toLowerCase()}`,
    xp: xp.toString(),
    referralXp: referralXp.toString(),
    totalXp: pointsTotal({ xp, referralXp }).toString(),
  }));
}

function leaderboardRanks(rows: Ranks[], viewer?: Address) {
  const index = viewer ? rows.findIndex(({ address }) => address === viewer) : -1;
  return { entries: rankEntries(rows), ...(index >= 0 && { viewerRank: index + 1 }) };
}

function xpWeek(
  week: Date,
  ruleVersion: string,
  estimated: boolean,
  results: Points,
): ReadResponse<'userXp'>['weeks'][number] {
  return {
    week: asWeek(week),
    ruleVersion,
    estimated,
    volume: results.volume.toString(),
    holdingScore: results.holdingScore.toString(),
    xp: results.xp.toString(),
    referralXp: results.referralXp.toString(),
    totalXp: pointsTotal(results).toString(),
  };
}

function missingWeek(): never {
  throw new ApiError(404, 'XP_WEEK_NOT_FOUND', '指定周的 XP 结果尚不可用');
}

export async function getUserXp(
  db: Database,
  deployment: Deployment,
  address: Address,
  query: ReadQuery<'userXp'>,
  now = new Date(),
): Promise<ReadResponse<'userXp'>> {
  const { chainId } = deployment;
  const pointEngine = createPointsEngine({ db, deployment });
  const current = asWeek(weekDate(now));
  const showEstimate = !query.week || query.week === current;
  const history =
    query.week === current
      ? Promise.resolve([])
      : db
          .select({
            week: xpWeekSnapshots.weekStart,
            ruleVersion: xpWeekSnapshots.ruleVersion,
            volume: xpWeekResults.volume,
            holdingScore: xpWeekResults.holdingScore,
            xp: xpWeekResults.xp,
            referralXp: xpWeekResults.referralXp,
          })
          .from(xpWeekSnapshots)
          .leftJoin(
            xpWeekResults,
            and(
              eq(xpWeekResults.chainId, xpWeekSnapshots.chainId),
              eq(xpWeekResults.weekStart, xpWeekSnapshots.weekStart),
              eq(xpWeekResults.address, address),
            ),
          )
          .where(
            and(
              eq(xpWeekSnapshots.chainId, chainId),
              query.week
                ? eq(
                    xpWeekSnapshots.weekStart,
                    new Date(`${query.week}T00:00:00Z`),
                  )
                : undefined,
            ),
          )
          .orderBy(desc(xpWeekSnapshots.weekStart));
  const [rows, total, estimated, rules] = await Promise.all([
    history,
    db
      .select({
        value:
          sql<bigint>`coalesce(sum(${xpWeekResults.xp} + ${xpWeekResults.referralXp}), 0)`.mapWith(
            BigInt,
          ),
      })
      .from(xpWeekResults)
      .where(
        and(
          eq(xpWeekResults.chainId, chainId),
          eq(xpWeekResults.address, address),
        ),
      ),
    showEstimate ? pointEngine.estimateCurrentWeek(now) : Promise.resolve(null),
    pointEngine.activeRules(now),
  ]);
  if (query.week && !showEstimate && !rows.length) missingWeek();
  const weeks = rows.map((row) =>
    xpWeek(row.week, row.ruleVersion, false, {
      volume: row.volume ?? 0n,
      holdingScore: row.holdingScore ?? 0n,
      xp: row.xp ?? 0n,
      referralXp: row.referralXp ?? 0n,
    }),
  );
  if (estimated)
    weeks.unshift(
      xpWeek(
        estimated.weekStart,
        estimated.ruleVersion,
        true,
        estimated.results.get(address) ?? emptyPoints,
      ),
    );
  return {
    totalXp: (total[0]?.value ?? 0n).toString(),
    weeks,
    currentRules: rules,
    notice: XP_RULE_NOTICE,
  };
}

export async function getLeaderboard(
  db: Database,
  deployment: Deployment,
  { scope, week, viewer }: ReadQuery<'leaderboard'>,
  now = new Date(),
): Promise<ReadResponse<'leaderboard'>> {
  const { chainId } = deployment;
  if (scope === 'total') {
    if (week) throw new ApiError(400, 'INVALID_WEEK', '累计排行榜无需指定周');
    const rows = await db
      .select({
        address: xpWeekResults.address,
        xp: sql<bigint>`sum(${xpWeekResults.xp})`.mapWith(BigInt),
        referralXp: sql<bigint>`sum(${xpWeekResults.referralXp})`.mapWith(
          BigInt,
        ),
      })
      .from(xpWeekResults)
      .where(eq(xpWeekResults.chainId, chainId))
      .groupBy(xpWeekResults.address)
      .having(sql`sum(${xpWeekResults.xp} + ${xpWeekResults.referralXp}) > 0`)
      .orderBy(
        desc(sql`sum(${xpWeekResults.xp} + ${xpWeekResults.referralXp})`),
        asc(xpWeekResults.address),
      )
      .limit(100);
    return {
      scope,
      week: null,
      ruleVersion: null,
      estimated: false,
      notice: XP_RULE_NOTICE,
      ...leaderboardRanks(rows, viewer),
    };
  }
  const current = asWeek(weekDate(now));
  if (!week || week === current) {
    const [points, snapshots] = await Promise.all([
      createPointsEngine({ db, deployment }).estimateCurrentWeek(now),
      db.select({ week: xpWeekSnapshots.weekStart }).from(xpWeekSnapshots)
        .where(eq(xpWeekSnapshots.chainId, chainId))
        .orderBy(desc(xpWeekSnapshots.weekStart)),
    ]);
    const rows = [...points.results]
      .map(([address, totals]) => ({ address, ...totals }))
      .filter((row) => pointsTotal(row) > 0n)
      .sort((a, b) => {
        const diff = pointsTotal(b) - pointsTotal(a);
        return diff === 0n
          ? a.address.localeCompare(b.address)
          : diff > 0n
            ? 1
            : -1;
      })
      .slice(0, 100);
    return {
      scope,
      week: asWeek(points.weekStart),
      ruleVersion: points.ruleVersion,
      estimated: true,
      notice: XP_RULE_NOTICE,
      settledWeeks: snapshots.map(({ week }) => asWeek(week)),
      ...leaderboardRanks(rows, viewer),
    };
  }
  const date = new Date(`${week}T00:00:00Z`);
  const total = sql`${xpWeekResults.xp} + ${xpWeekResults.referralXp}`;
  const [snapshots, rows] = await Promise.all([
    db
      .select({ ruleVersion: xpWeekSnapshots.ruleVersion })
      .from(xpWeekSnapshots)
      .where(
        and(
          eq(xpWeekSnapshots.chainId, chainId),
          eq(xpWeekSnapshots.weekStart, date),
        ),
      )
      .limit(1),
    db
      .select({
        address: xpWeekResults.address,
        xp: xpWeekResults.xp,
        referralXp: xpWeekResults.referralXp,
      })
      .from(xpWeekResults)
      .where(
        and(
          eq(xpWeekResults.chainId, chainId),
          eq(xpWeekResults.weekStart, date),
          sql`${total} > 0`,
        ),
      )
      .orderBy(desc(total), asc(xpWeekResults.address))
      .limit(100),
  ]);
  if (!snapshots[0]) missingWeek();
  return {
    scope,
    week,
    ruleVersion: snapshots[0].ruleVersion,
    estimated: false,
    notice: XP_RULE_NOTICE,
    ...leaderboardRanks(rows, viewer),
  };
}
