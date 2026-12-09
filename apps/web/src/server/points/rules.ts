import { createHash } from 'node:crypto';
import { blitzDeployment } from 'kismet-sdk';
import { isAddress, type Address, type Hash } from 'viem';
import { z } from 'zod';

export const XP_WEEK_SECONDS = 604_800n;
export const XP_SETTLEMENT_GRACE_SECONDS = 3_600n;
export const XP_PAIR_SECONDS = 600n;
export const XP_MIN_HOLDING_SECONDS = 3_600n;
export const XP_REFERRAL_WEEKS = 8n;
export const XP_RULE_NOTICE = '测试网 XP 暂无货币价值，规则可能调整';

const natural = z.string().regex(/^(0|[1-9][0-9]{0,38})$/);
const ruleFields = z.strictObject({
  version: z.string().regex(/^[a-zA-Z0-9._-]{1,64}$/),
  effectiveAt: z.iso.datetime(),
  volumeWeight: natural,
  holdingWeight: natural,
  volumeCap: natural,
  holdingCap: natural,
  referralThreshold: natural.refine((value) => value !== '0'),
  referralBps: z.number().int().min(0).max(10_000),
  referralCap: natural,
  blitzWeight: natural.optional(),
  blitzCap: natural.optional(),
});

function validBlitzRules({
  version,
  blitzWeight,
  blitzCap,
}: z.infer<typeof ruleFields>) {
  if (blitzWeight === undefined && blitzCap === undefined)
    return version !== 'xp-v2-blitz';
  return (
    version !== 'xp-v1' && blitzWeight !== undefined && blitzCap !== undefined
  );
}

const blitzRuleError = 'Blitz 积分权重与上限须同时配置，且不能修改 xp-v1';
export const xpRulesSchema = ruleFields.refine(validBlitzRules, blitzRuleError);

export type XpRules = Readonly<z.infer<typeof xpRulesSchema>>;

export const DEFAULT_XP_RULES = Object.freeze({
  version: 'xp-v1',
  effectiveAt: '1970-01-01T00:00:00.000Z',
  volumeWeight: '1',
  holdingWeight: '2',
  volumeCap: '2000000000',
  holdingCap: '2000000000',
  referralThreshold: '100',
  referralBps: 1_000,
  referralCap: '1000',
}) satisfies XpRules;

export const DEFAULT_BLITZ_XP_RULES = Object.freeze({
  ...DEFAULT_XP_RULES,
  version: 'xp-v2-blitz',
  effectiveAt: timestampDate(
    weekStart(BigInt(blitzDeployment.config.genesis)),
  ).toISOString(),
  blitzWeight: '1',
  blitzCap: '500000000',
}) satisfies XpRules;

export function configuredXpRules(
  env: Readonly<Record<string, string | undefined>> = process.env,
): XpRules {
  if (!env.XP_RULES) return DEFAULT_BLITZ_XP_RULES;
  return xpRulesSchema.parse(JSON.parse(env.XP_RULES));
}

const systemAddress = z.custom<Address>(
  (value) => typeof value === 'string' && isAddress(value, { strict: false }),
);

const xpSnapshotSchema = ruleFields
  .extend({
    systemAddresses: z.array(systemAddress),
    pairSeconds: z.literal(Number(XP_PAIR_SECONDS)),
    minHoldingSeconds: z.literal(Number(XP_MIN_HOLDING_SECONDS)),
    weekSeconds: z.literal(Number(XP_WEEK_SECONDS)),
    settlementGraceSeconds: z.literal(Number(XP_SETTLEMENT_GRACE_SECONDS)),
    referralWeeks: z.literal(Number(XP_REFERRAL_WEEKS)),
    blitzVerifyingContract: systemAddress.optional(),
  })
  .refine(validBlitzRules, blitzRuleError);

export type XpSnapshot = z.infer<typeof xpSnapshotSchema>;

export function makeXpSnapshot(
  rules: XpRules,
  addresses: ReadonlySet<Address>,
  blitzVerifyingContract?: Address,
): XpSnapshot {
  return xpSnapshotSchema.parse({
    ...rules,
    systemAddresses: [...addresses].sort(),
    pairSeconds: Number(XP_PAIR_SECONDS),
    minHoldingSeconds: Number(XP_MIN_HOLDING_SECONDS),
    weekSeconds: Number(XP_WEEK_SECONDS),
    settlementGraceSeconds: Number(XP_SETTLEMENT_GRACE_SECONDS),
    referralWeeks: Number(XP_REFERRAL_WEEKS),
    ...(rules.blitzWeight !== undefined && blitzVerifyingContract
      ? { blitzVerifyingContract }
      : {}),
  });
}

export function xpChecksum(snapshot: XpSnapshot): Hash {
  // Zod 按固定顺序重建对象。旧快照省略 Blitz 字段，保持原校验和。
  return `0x${createHash('sha256')
    .update(JSON.stringify(xpSnapshotSchema.parse(snapshot)))
    .digest('hex')}`;
}

export function verifyXpSnapshot(
  raw: unknown,
  version: string,
  checksum: Hash,
): XpSnapshot | undefined {
  const snapshot = xpSnapshotSchema.safeParse(raw);
  if (
    snapshot.success &&
    snapshot.data.version === version &&
    xpChecksum(snapshot.data) === checksum
  ) {
    return snapshot.data;
  }
}

export function weekStart(timestamp: bigint): bigint {
  // Unix 纪元本身为 UTC 周四 00:00。
  return (
    timestamp -
    (((timestamp % XP_WEEK_SECONDS) + XP_WEEK_SECONDS) % XP_WEEK_SECONDS)
  );
}

export function unixSeconds(date: Date): bigint {
  return BigInt(Math.floor(date.getTime() / 1_000));
}

export function timestampDate(timestamp: bigint): Date {
  return new Date(Number(timestamp) * 1_000);
}

export function tradeCollateral(trade: {
  side: 'buy' | 'sell';
  collateralAmount: bigint;
  protocolFee: bigint;
  integratorFee: bigint;
}) {
  return trade.side === 'buy'
    ? trade.collateralAmount - trade.protocolFee - trade.integratorFee
    : trade.collateralAmount;
}
