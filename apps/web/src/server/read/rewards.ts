import { createHash } from 'node:crypto';
import { and, asc, desc, eq, lte, or, sql } from 'drizzle-orm';
import type { ReadQuery, ReadResponse } from 'kismet-api';
import { fromUnixSeconds, toUnixSeconds, type Deployment } from 'kismet-sdk';
import type { Address } from 'viem';
import { maskWallet } from '../../lib/share';
import { ApiError } from '../api/http';
import type { Database } from '../db/client';
import { xpWeekResults, xpWeekSnapshots } from '../db/schema';
import type { XpScore } from '../points/calculate';
import { createPointsEngine } from '../points/engine';
import {
  verifyXpSnapshot,
  weekStart,
  XP_MIN_HOLDING_SECONDS,
  XP_REFERRAL_WEEKS,
  XP_RULE_NOTICE,
  XP_SETTLEMENT_GRACE_SECONDS,
  XP_WEEK_SECONDS,
} from '../points/rules';

type Points = XpScore;
const emptyPoints: Points = {
  volume: 0n,
  holdingScore: 0n,
  blitzXp: 0n,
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
    blitzXp: results.blitzXp.toString(),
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
            blitzXp: xpWeekResults.blitzXp,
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
      blitzXp: row.blitzXp ?? 0n,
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

function xpShareId(chainId: number, address: Address) {
  return createHash('sha256')
    .update(`${chainId}:${address.toLowerCase()}`)
    .digest('hex');
}

export async function getLeaderboard(
  db: Database,
  deployment: Deployment,
  { scope, week, viewer }: ReadQuery<'leaderboard'>,
  now = new Date(),
  shareId?: string,
): Promise<ReadResponse<'leaderboard'>> {
  const { chainId } = deployment;
  const wanted = viewer ? xpShareId(chainId, viewer) : shareId;
  if (scope === 'total' && week)
    throw new ApiError(400, 'INVALID_WEEK', '累计排行榜无需指定周');

  const currentDate = weekDate(now);
  const current = asWeek(currentDate);
  const estimated = scope === 'week' && (!week || week === current);
  const selected =
    scope === 'week' && week ? new Date(`${week}T00:00:00Z`) : currentDate;
  const prior = fromUnixSeconds(toUnixSeconds(selected) - XP_WEEK_SECONDS);
  const byChain = eq(xpWeekResults.chainId, chainId);
  const settledScope = eq(xpWeekSnapshots.chainId, chainId);
  const total = sql<bigint>`${xpWeekResults.xp} + ${xpWeekResults.referralXp}`;
  const snapshotsRequest = db
    .select({
      weekStart: xpWeekSnapshots.weekStart,
      ruleVersion: xpWeekSnapshots.ruleVersion,
      settledAt: xpWeekSnapshots.settledAt,
    })
    .from(xpWeekSnapshots)
    .where(settledScope)
    .orderBy(desc(xpWeekSnapshots.weekStart));

  const [snapshots, amounts, previous, estimate] = await Promise.all([
    snapshotsRequest,
    db
      .select({
        distributed: sql<bigint>`coalesce(sum(${total}), 0)`.mapWith(BigInt),
      })
      .from(xpWeekResults)
      .where(byChain),
    db
      .select({ address: xpWeekResults.address, total: total.mapWith(BigInt) })
      .from(xpWeekResults)
      .where(and(byChain, eq(xpWeekResults.weekStart, prior))),
    createPointsEngine({ db, deployment }).estimateCurrentWeek(now),
  ]);
  const settled = snapshots.find(({ weekStart }) => asWeek(weekStart) === week);
  if (scope === 'week' && !estimated && !settled) missingWeek();

  const comparisonAvailable = snapshots.some(
    ({ weekStart }) => weekStart.getTime() === prior.getTime(),
  );
  const previousXp = new Map(
    previous.map(({ address, total }) => [address, total]),
  );
  const results = estimate.results;
  const positions = estimated
    ? rankEstimate(results, chainId, wanted)
    : await readSettledRanks(
        db,
        chainId,
        scope === 'week' ? selected : undefined,
        viewer,
        shareId,
        scope === 'total' ? results : undefined,
      );
  const entries = positions.rows.map((row) => {
    const { address, rank, xp, referralXp } = row;
    const score = pointsTotal(row);
    const weekXp =
      scope === 'total'
        ? pointsTotal(results.get(address) ?? emptyPoints)
        : score;
    const previousWeekDelta = comparisonAvailable
      ? (weekXp - (previousXp.get(address) ?? 0n)).toString()
      : null;
    return {
      rank,
      address: maskWallet(address),
      shareId: xpShareId(chainId, address),
      xp: xp.toString(),
      referralXp: referralXp.toString(),
      totalXp: score.toString(),
      weekDelta: weekXp.toString(),
      previousWeekDelta,
    };
  });
  const viewerEntry = entries.find((entry) => entry.shareId === wanted);
  return {
    scope,
    week: scope === 'total' ? null : asWeek(selected),
    ruleVersion:
      scope === 'total'
        ? null
        : (settled?.ruleVersion ?? estimate?.ruleVersion ?? null),
    estimated,
    notice: XP_RULE_NOTICE,
    currentWeek: current,
    distributedXp: (amounts[0]?.distributed ?? 0n).toString(),
    currentWeekEstimatedXp: [...results.values()]
      .reduce((sum, row) => sum + pointsTotal(row), 0n)
      .toString(),
    rankedTraders: positions.count,
    lastSettledAt:
      snapshots
        .reduce<Date | null>(
          (latest, row) =>
            !latest || row.settledAt > latest ? row.settledAt : latest,
          null,
        )
        ?.toISOString() ?? null,
    settledWeeks: snapshots.map(({ weekStart }) => asWeek(weekStart)),
    entries: entries.filter(({ rank }) => rank <= 100),
    ...(viewerEntry && { viewerEntry, viewerRank: viewerEntry.rank }),
  };
}

async function readSettledRanks(
  db: Database,
  chainId: number,
  week?: Date,
  viewer?: Address,
  shareId?: string,
  estimate?: ReadonlyMap<Address, Pick<Points, 'xp' | 'referralXp'>>,
) {
  const projected = estimate?.size
    ? sql`
    union all
    select address, xp, referral_xp from jsonb_to_recordset(${JSON.stringify(
      Array.from(estimate, ([address, { xp, referralXp }]) => ({
        address,
        xp: xp.toString(),
        referral_xp: referralXp.toString(),
      })),
    )}::jsonb) as estimate(address text, xp numeric, referral_xp numeric)
  `
    : sql``;
  const sources = db.$with('xp_sources').as(
    db.select({
      address: sql<Address>`address`.as('address'),
      xp: sql<bigint>`xp`.as('xp'),
      referralXp: sql<bigint>`referral_xp`.as('referral_xp'),
    }).from(sql`(
      select address, xp, referral_xp from ${xpWeekResults}
      where ${and(eq(xpWeekResults.chainId, chainId), week ? eq(xpWeekResults.weekStart, week) : undefined)}
      ${projected}
    ) as scores`),
  );
  const total = sql`sum(${sources.xp} + ${sources.referralXp})`;
  const ranked = db.$with('xp_ranked').as(
    db
      .select({
        address: sources.address,
        xp: sql<bigint>`sum(${sources.xp})`.mapWith(BigInt).as('xp'),
        referralXp: sql<bigint>`sum(${sources.referralXp})`
          .mapWith(BigInt)
          .as('referral_xp'),
        rank: sql<number>`row_number() over (order by ${total} desc, ${sources.address} asc)`
          .mapWith(Number)
          .as('rank'),
        count: sql<number>`count(*) over ()`.mapWith(Number).as('total_ranks'),
      })
      .from(sources)
      .groupBy(sources.address)
      .having(sql`${total} > 0`),
  );
  const rows = await db
    .with(sources, ranked)
    .select()
    .from(ranked)
    .where(
      or(
        lte(ranked.rank, 100),
        viewer ? eq(ranked.address, viewer) : undefined,
        shareId
          ? sql`encode(sha256(convert_to(${String(chainId)} || ':' || lower(${ranked.address}), 'UTF8')), 'hex') = ${shareId}`
          : undefined,
      ),
    )
    .orderBy(asc(ranked.rank));
  return { rows, count: rows[0]?.count ?? 0 };
}

function rankEstimate(
  results: ReadonlyMap<Address, Pick<Points, 'xp' | 'referralXp'>>,
  chainId: number,
  wanted?: string,
) {
  const ranked = [...results]
    .map(([address, points]) => ({ address, ...points }))
    .filter((row) => pointsTotal(row) > 0n)
    .sort((a, b) => {
      const diff = pointsTotal(b) - pointsTotal(a);
      return diff === 0n
        ? a.address.localeCompare(b.address)
        : diff > 0n
          ? 1
          : -1;
    });
  const rows = ranked
    .map((row, index) => ({ ...row, rank: index + 1 }))
    .filter(
      ({ rank, address }) =>
        rank <= 100 ||
        (wanted !== undefined && xpShareId(chainId, address) === wanted),
    );
  return { rows, count: ranked.length };
}

export async function getLeaderboardRules(
  db: Database,
  deployment: Deployment,
  { week }: ReadQuery<'xpRules'>,
  now = new Date(),
): Promise<ReadResponse<'xpRules'>> {
  const current = weekDate(now);
  const start = week ? new Date(`${week}T00:00:00Z`) : current;
  const estimated = asWeek(start) === asWeek(current);
  const shared = {
    week: asWeek(start),
    settlesAfter: fromUnixSeconds(
      toUnixSeconds(start) + XP_WEEK_SECONDS + XP_SETTLEMENT_GRACE_SECONDS,
    ).toISOString(),
    notice: XP_RULE_NOTICE,
  };
  if (estimated)
    return {
      ...shared,
      estimated,
      rules: await createPointsEngine({ db, deployment }).activeRules(now),
      settledAt: null,
      configChecksum: null,
      indexedBlock: null,
      minHoldingSeconds: Number(XP_MIN_HOLDING_SECONDS),
      referralWeeks: Number(XP_REFERRAL_WEEKS),
    };
  const [row] = await db
    .select()
    .from(xpWeekSnapshots)
    .where(
      and(
        eq(xpWeekSnapshots.chainId, deployment.chainId),
        eq(xpWeekSnapshots.weekStart, start),
      ),
    );
  if (!row) missingWeek();
  const snapshot = verifyXpSnapshot(
    row.config,
    row.ruleVersion,
    row.configChecksum,
  );
  if (!snapshot)
    throw new ApiError(503, 'XP_SNAPSHOT_INVALID', 'XP 规则快照暂不可用');
  return {
    ...shared,
    estimated,
    rules: snapshot,
    settledAt: row.settledAt.toISOString(),
    configChecksum: row.configChecksum,
    indexedBlock: row.indexedBlock.toString(),
    minHoldingSeconds: snapshot.minHoldingSeconds,
    referralWeeks: snapshot.referralWeeks,
  };
}
