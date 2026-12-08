import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm';
import {
  calMarginalPrice,
  isWinner,
  powerCurveParams,
  toUnixSeconds,
  type Deployment,
} from 'kismet-sdk';
import type { Address } from 'viem';
import type { ReadQuery, ReadResponse } from 'kismet-api';
import type { Database } from '../db/client';
import {
  badges,
  curveSnapshots,
  holdings,
  invitations,
  inviteCodes,
  markets,
  outcomes,
  outcomeSupplies,
  questions,
  termsConsents,
  xpWeekResults,
} from '../db/schema';
import { holdingKey, readPnlLedger } from '../points/holdings';
import { pnlReturn } from '../../lib/pnl';
import { badgeEligibility, configuredBadgeType } from '../users/badge';
import { readOfficialTerms } from '../users/terms';
import { marketStatusSql } from './markets';

const otUnit = 10n ** 18n;
const priceValueScale = 10n ** 30n;

export async function getHoldings(
  db: Database,
  deployment: Deployment,
  address: Address,
  now = new Date(),
): Promise<ReadResponse<'userHoldings'>> {
  const rows = await db
    .select({
      market: markets.market,
      title: questions.title,
      status: marketStatusSql(toUnixSeconds(now)),
      tokenId: holdings.tokenId,
      name: outcomes.name,
      amount: holdings.amount,
      supply: outcomeSupplies.supply,
      curve: curveSnapshots,
    })
    .from(holdings)
    .innerJoin(
      markets,
      and(
        eq(markets.chainId, holdings.chainId),
        eq(markets.market, holdings.market),
      ),
    )
    .innerJoin(
      questions,
      and(
        eq(questions.chainId, markets.chainId),
        eq(questions.questionId, markets.questionId),
      ),
    )
    .innerJoin(
      outcomes,
      and(
        eq(outcomes.chainId, markets.chainId),
        eq(outcomes.questionId, markets.questionId),
        eq(outcomes.tokenId, holdings.tokenId),
      ),
    )
    .leftJoin(
      outcomeSupplies,
      and(
        eq(outcomeSupplies.chainId, holdings.chainId),
        eq(outcomeSupplies.market, holdings.market),
        eq(outcomeSupplies.tokenId, holdings.tokenId),
      ),
    )
    .leftJoin(
      curveSnapshots,
      and(
        eq(curveSnapshots.chainId, markets.chainId),
        eq(curveSnapshots.address, markets.curve),
      ),
    )
    .where(
      and(
        eq(holdings.chainId, deployment.chainId),
        eq(holdings.address, address),
        gt(holdings.amount, 0n),
      ),
    )
    .orderBy(asc(markets.market), asc(holdings.tokenId));
  if (!rows.length) return [];
  const { positions } = await readPnlLedger(
    db,
    deployment.chainId,
    [address],
    [...new Set(rows.map(({ market }) => market))],
  );
  const defaultCurve = powerCurveParams(deployment.config.curveParams);
  return rows.map(({ amount, tokenId, curve, supply, ...row }) => {
    const cost =
      positions.get(`${address}:${holdingKey(row.market, tokenId)}`)?.cost ??
      0n;
    const price = calMarginalPrice(
      curve ? { ...defaultCurve, ...curve } : defaultCurve,
      supply ?? 0n,
    );
    const estimatedValue = (price * amount) / priceValueScale;
    const unrealizedPnl = estimatedValue - cost;
    return {
      ...row,
      tokenId: tokenId.toString(),
      amount: amount.toString(),
      cost: cost.toString(),
      averageCost: ((cost * otUnit) / amount).toString(),
      marginalPrice: price.toString(),
      estimatedValue: estimatedValue.toString(),
      unrealizedPnl: unrealizedPnl.toString(),
      unrealizedReturn: pnlReturn(unrealizedPnl, cost),
    };
  });
}

export async function getClaimable(
  db: Database,
  chainId: number,
  address: Address,
): Promise<ReadResponse<'userClaimable'>> {
  const rows = await db
    .select({
      market: markets.market,
      title: questions.title,
      status: questions.status,
      tokenId: holdings.tokenId,
      amount: holdings.amount,
      pool: markets.totalMarketCap,
      answer: questions.answer,
    })
    .from(holdings)
    .innerJoin(
      markets,
      and(
        eq(markets.chainId, holdings.chainId),
        eq(markets.market, holdings.market),
      ),
    )
    .innerJoin(
      questions,
      and(
        eq(questions.chainId, markets.chainId),
        eq(questions.questionId, markets.questionId),
      ),
    )
    .where(
      and(
        eq(holdings.chainId, chainId),
        eq(holdings.address, address),
        gt(holdings.amount, 0n),
        inArray(questions.status, ['finalised', 'timeout']),
      ),
    )
    .orderBy(asc(markets.market), asc(holdings.tokenId));
  const positions = new Map<
    Address,
    {
      title: string;
      status: 'finalised' | 'timeout';
      pool: bigint;
      answer: bigint;
      winningOt: bigint;
      outcomes: { tokenId: string; amount: string }[];
    }
  >();
  for (const { market, title, status, pool, answer, tokenId, amount } of rows) {
    if (
      (status !== 'finalised' && status !== 'timeout') ||
      !isWinner(answer, tokenId)
    )
      continue;
    const position = positions.get(market) ?? {
      title,
      status,
      pool,
      answer,
      winningOt: 0n,
      outcomes: [],
    };
    position.winningOt += amount;
    position.outcomes.push({
      tokenId: tokenId.toString(),
      amount: amount.toString(),
    });
    positions.set(market, position);
  }
  if (!positions.size) return [];
  const supplies = await db
    .select()
    .from(outcomeSupplies)
    .where(
      and(
        eq(outcomeSupplies.chainId, chainId),
        inArray(outcomeSupplies.market, [...positions.keys()]),
      ),
    );
  const winningSupplies = new Map<Address, bigint>();
  for (const { market, supply, tokenId } of supplies) {
    if (isWinner(positions.get(market)!.answer, tokenId)) {
      winningSupplies.set(market, (winningSupplies.get(market) ?? 0n) + supply);
    }
  }
  return [...positions.entries()].flatMap(
    ([market, { title, status, pool, winningOt, outcomes }]) => {
      const remaining = winningSupplies.get(market) ?? 0n;
      if (remaining === 0n) return [];
      return [
        {
          market,
          title,
          status,
          winningOt: winningOt.toString(),
          remainingWinningSupply: remaining.toString(),
          pool: pool.toString(),
          estimatedPayout: ((pool * winningOt) / remaining).toString(),
          outcomes,
        },
      ];
    },
  );
}

export async function getInvites(
  db: Database,
  chainId: number,
  address: Address,
): Promise<ReadResponse<'userInvites'>> {
  const [codes, ownBinding, invitees, xp] = await Promise.all([
    db
      .select({ code: inviteCodes.code })
      .from(inviteCodes)
      .where(
        and(eq(inviteCodes.chainId, chainId), eq(inviteCodes.owner, address)),
      )
      .limit(1),
    db
      .select({ invalidatedAt: invitations.invalidatedAt })
      .from(invitations)
      .where(
        and(eq(invitations.chainId, chainId), eq(invitations.invitee, address)),
      )
      .limit(1),
    db
      .select({
        count: sql<number>`count(*)`.mapWith(Number),
        valid:
          sql<number>`count(*) filter (where ${invitations.invalidatedAt} is null)`.mapWith(
            Number,
          ),
      })
      .from(invitations)
      .where(
        and(eq(invitations.chainId, chainId), eq(invitations.inviter, address)),
      ),
    db
      .select({
        referral:
          sql<bigint>`coalesce(sum(${xpWeekResults.referralXp}), 0)`.mapWith(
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
  ]);
  return {
    code: codes[0]?.code ?? null,
    bound: ownBinding.length > 0,
    bindingValid: ownBinding[0]?.invalidatedAt === null,
    invited: invitees[0]?.count ?? 0,
    validInvitees: invitees[0]?.valid ?? 0,
    referralXp: (xp[0]?.referral ?? 0n).toString(),
  };
}

export async function getBadge(
  db: Database,
  deployment: Deployment,
  address: Address,
): Promise<ReadResponse<'userBadge'>> {
  const badge = deployment.addresses.badge.toLowerCase() as Address;
  const badgeType = configuredBadgeType();
  const [eligible, claimed] = await Promise.all([
    badgeEligibility(db, deployment, address),
    db
      .select({ txHash: badges.txHash })
      .from(badges)
      .where(
        and(
          eq(badges.chainId, deployment.chainId),
          eq(badges.badge, badge),
          eq(badges.recipient, address),
          eq(badges.badgeType, badgeType),
        ),
      )
      .limit(1),
  ]);
  return {
    badge,
    badgeType: badgeType.toString(),
    eligible,
    claimed: claimed.length > 0,
    ...(claimed[0] && { txHash: claimed[0].txHash }),
  };
}

export async function getTerms(
  db: Database,
  chainId: number,
  address: Address,
  { version, contentHash }: ReadQuery<'userTerms'>,
): Promise<ReadResponse<'userTerms'>> {
  const [row] = await db
    .select({ hash: termsConsents.contentHash, at: termsConsents.acceptedAt })
    .from(termsConsents)
    .where(
      and(
        eq(termsConsents.chainId, chainId),
        eq(termsConsents.address, address),
        eq(termsConsents.version, version),
      ),
    )
    .limit(1);
  const official = readOfficialTerms();
  const officialHash =
    official?.version === version ? official.contentHash : undefined;
  const storedHash = row?.hash.toLowerCase();
  return {
    version,
    accepted:
      storedHash !== undefined &&
      (!contentHash || storedHash === contentHash.toLowerCase()) &&
      (!officialHash || storedHash === officialHash),
    contentHash: row?.hash ?? null,
    acceptedAt: row?.at.toISOString() ?? null,
  };
}
