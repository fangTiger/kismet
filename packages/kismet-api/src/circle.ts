import { z } from 'zod';
import {
  addressSchema as address,
  hashSchema,
  uint256String,
  type Endpoint,
} from './common.js';

const uint256 = uint256String.transform(BigInt);
const amount = uint256.refine((value) => value > 0n);
export const circleBusinessKey = z
  .string()
  .min(8)
  .max(128)
  .regex(/^[a-zA-Z0-9_:/.-]+$/);
const challengeId = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-zA-Z0-9_-]+$/);
const common = {
  key: circleBusinessKey,
  account: address,
  expiredChallengeId: challengeId.optional(),
};
const outcome = { ...common, market: address, tokenId: uint256, amount };
const blitzRoundId = uint256.describe('Blitz 轮号，十进制整数字符串');

export const circleIntent = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('approveCollateral'), ...outcome }),
  z.strictObject({ kind: z.literal('approveOutcome'), ...outcome }),
  z.strictObject({ kind: z.literal('buy'), ...outcome, minimum: uint256 }),
  z.strictObject({ kind: z.literal('sell'), ...outcome, minimum: uint256 }),
  z.strictObject({ kind: z.literal('claim'), ...common, market: address }),
  z.strictObject({
    kind: z.literal('blitzApprove'),
    ...common,
    amount: amount.describe('USDC 最小单位，最多为当前单账户单轮上限的 100 倍'),
  }),
  z.strictObject({
    kind: z.literal('blitzBet'),
    ...common,
    roundId: blitzRoundId,
    outcome: z.union([z.literal(0), z.literal(1), z.literal(2)]),
    amount: amount.describe('USDC 最小单位，须符合链上的当轮下注限额'),
  }),
  z.strictObject({
    kind: z.literal('blitzClaim'),
    ...common,
    roundIds: z.array(blitzRoundId).min(1).max(50),
  }),
  z.strictObject({
    kind: z.literal('blitzSettleAndClaim'),
    ...common,
    roundId: blitzRoundId,
  }),
  z.strictObject({
    kind: z.literal('claimBadge'),
    ...common,
    badgeType: uint256,
    expiry: uint256,
    signature: z
      .string()
      .regex(/^0x[0-9a-fA-F]{130}$/)
      .transform((value) => value as `0x${string}`),
  }),
]);

export type CircleIntent = z.output<typeof circleIntent>;
export const circleTokens = z.object({
  userToken: z.string().min(1),
  encryptionKey: z.string().min(1),
});
export const circleSession = circleTokens.extend({
  expiresAt: z.number().int(),
  binding: z.string().min(1),
  walletAddress: address.nullable(),
  recoveryCode: z.string().optional(),
});
export const circleInitialization = z.union([
  z.object({ challengeId }),
  z.object({ walletAddress: address }),
]);
export const circleChallenge = z.object({
  challengeId,
});
export const circleTransaction = z.object({
  state: z.enum([
    'INITIATED',
    'CLEARED',
    'QUEUED',
    'SENT',
    'STUCK',
    'CONFIRMED',
    'COMPLETE',
    'FAILED',
    'DENIED',
    'CANCELLED',
  ]),
  txHash: hashSchema.nullable(),
  errorReason: z.string().nullable(),
});
export type CircleTransactionState = z.output<
  typeof circleTransaction
>['state'];
export const circleTransactionLookup = circleTransaction.extend({
  id: z.uuid(),
});

const authErrors = [400, 401, 403, 404, 409, 429, 451, 503] as const;

export const circleEndpoints = {
  session: {
    path: '/api/circle/session',
    method: 'post',
    body: z.strictObject({ create: z.boolean().default(true) }),
    response: circleSession,
    errors: authErrors,
  },
  initialize: {
    path: '/api/circle/initialize',
    method: 'post',
    body: z.strictObject({
      complete: z.boolean().optional(),
      expiredChallengeId: challengeId.optional(),
    }),
    response: circleInitialization,
    errors: authErrors,
  },
  contract: {
    path: '/api/circle/challenges/contract',
    method: 'post',
    body: circleIntent,
    response: circleChallenge,
    errors: authErrors,
  },
  signMessage: {
    path: '/api/circle/challenges/sign-message',
    method: 'post',
    body: z.strictObject({
      nonce: z.string().regex(/^[a-f0-9]{32}$/),
      message: z.string().min(1).max(2048),
    }),
    response: circleChallenge,
    errors: authErrors,
  },
  transaction: {
    path: '/api/circle/transactions/{id}',
    method: 'get',
    params: z.object({ id: z.union([z.uuid(), z.literal('by-ref')]) }),
    query: z.object({ refId: circleBusinessKey.optional() }),
    response: z.union([circleTransactionLookup, circleTransaction]),
    errors: authErrors,
  },
  logout: {
    path: '/api/circle/logout',
    method: 'post',
    response: z.object({ ok: z.literal(true) }),
    errors: authErrors,
  },
  recover: {
    path: '/api/circle/recover',
    method: 'post',
    body: z.strictObject({ recoveryCode: z.string().max(45) }),
    response: circleSession,
    errors: authErrors,
  },
} as const satisfies Record<string, Endpoint>;
