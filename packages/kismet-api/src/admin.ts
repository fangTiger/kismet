import { httpsMarketImage } from './market-image.js';
import { z } from 'zod';
import {
  hashSchema,
  hexData,
  uint256String,
  uintString,
  type Endpoint,
} from './common.js';

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const timestamp = z.iso.datetime();
const baseText = (max: number) => z.string().trim().min(1).max(max);
const encoder = new TextEncoder();
const localized = z.object({ zh: baseText(512), en: baseText(512) });
const amount = uint256String.transform(BigInt);
const positiveAmount = amount.refine((value) => value > 0n);
const inputTime = z.iso
  .datetime({ offset: true })
  .transform((value) => new Date(value))
  .refine(
    (value) => Number.isFinite(value.getTime()) && value.getTime() % 1000 === 0,
  );

export const questionInputSchema = z.object({
  chainTitle: baseText(1000).refine(
    (value) => encoder.encode(value).length <= 1000,
  ),
  title: localized,
  outcomes: z
    .array(localized)
    .min(2)
    .max(32)
    .refine((items) => {
      const names = items.map(({ en }) => en);
      return (
        names.every((name) => encoder.encode(name).length <= 50) &&
        new Set(names).size === names.length
      );
    }),
  category: baseText(128),
  imageUri: z
    .string()
    .trim()
    .max(2048)
    .refine((uri) => !uri || Boolean(httpsMarketImage(uri)))
    .optional(),
  opensAt: inputTime,
  closesAt: inputTime,
  evidenceRequirements: baseText(4096),
  otSeed: positiveAmount,
  maxSeedSpend: positiveAmount,
  status: z.enum(['draft', 'scheduled']),
});

const question = z.object({
  id: z.uuid(),
  chainTitle: z.string(),
  title: localized,
  outcomes: z.array(localized).min(2).max(32),
  category: z.string(),
  imageUri: z.string().optional(),
  opensAt: timestamp,
  closesAt: timestamp,
  evidenceRequirements: z.string(),
  otSeed: uintString,
  maxSeedSpend: uintString,
  status: z.enum(['draft', 'scheduled', 'opened', 'failed']),
  questionId: hashSchema.nullable(),
  market: address.nullable(),
  txHash: hashSchema.nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
});
const questionParams = z.object({ id: z.uuid() });

export const QUESTION_BATCH_LIMIT = 50;
const batchStatus = z.enum(['draft', 'scheduled']);
const batchBody = z.object({
  rows: z.array(z.unknown()).min(1).max(QUESTION_BATCH_LIMIT),
  status: batchStatus.default('draft'),
});
const batchActions = z.object({
  action: z.enum(['scheduled', 'draft', 'delete', 'copy']),
  ids: z
    .array(z.uuid())
    .min(1)
    .max(QUESTION_BATCH_LIMIT)
    .refine((ids) => new Set(ids).size === ids.length),
});
const rowIssue = z.object({
  code: z.enum([
    'field',
    'timeOrder',
    'opensPast',
    'imageHost',
    'chainUnavailable',
    'tick',
    'batchDuplicate',
    'bankDuplicate',
    'chainDuplicate',
    'rowBudget',
  ]),
  field: questionInputSchema.keyof().optional(),
});
const batchPreview = z.object({
  rows: z.array(
    z.object({
      number: z.number(),
      title: z.string(),
      errors: z.array(rowIssue),
      warnings: z.array(rowIssue),
    }),
  ),
  totalSeedSpend: z.string().regex(/^(0|[1-9]\d{0,79})$/),
  balance: uintString.nullable(),
  warnings: z.array(z.enum(['budget', 'balanceUnavailable'])),
  groups: z.array(z.array(z.number().int().positive())),
});
const queryDate = z.iso
  .datetime({ offset: true })
  .transform((value) => new Date(value));
const openSort = z.enum(['opensAsc', 'opensDesc', 'newest']);
export const questionListQuery = z
  .object({
    page: z.coerce.number().int().min(1).max(1_000_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(50).default(25),
    status: question.shape.status.optional(),
    category: baseText(128).optional(),
    opensFrom: queryDate.optional(),
    opensTo: queryDate.optional(),
    sort: openSort.default('newest'),
  })
  .refine(
    ({ opensFrom, opensTo }) => !opensFrom || !opensTo || opensFrom <= opensTo,
  );

const resolveFields = {
  action: z.literal('resolve'),
  questionId: hashSchema,
  evidenceUri: baseText(4096),
};
const unresolve = z.object({
  action: z.literal('unresolve'),
  questionId: hashSchema,
});

export const resolutionInputSchema = z.discriminatedUnion('action', [
  z.object({ ...resolveFields, answer: amount }),
  unresolve,
]);
export const resolutionConfirmationSchema = z.object({
  fingerprint: hashSchema,
});

const resolutionPreview = z.object({
  params: z.discriminatedUnion('action', [
    z.object({ ...resolveFields, answer: uint256String }),
    unresolve,
  ]),
  snapshot: z.object({
    currentAnswer: uintString,
    lastResolvedAt: uintString,
    lastUnresolvedAt: uintString,
    correctionsUsed: z.int().nonnegative(),
    disputeWindowSeconds: uintString,
  }),
  confirmation: resolutionConfirmationSchema,
});

export const maxResolutionCorrections = 3;

const resolutionResult = z.object({
  status: z.enum(['pending', 'confirmed', 'reverted', 'superseded_external']),
  txHash: hashSchema.nullable(),
  resolvedAt: uintString.nullable(),
  disputeWindowEndsAt: uintString.nullable(),
});

const resolutionMarket = z.object({
  questionId: hashSchema,
  market: address,
  title: localized,
  outcomes: z.array(z.object({ answer: uintString, name: localized })),
  status: z.enum(['awaiting_resolution', 'dispute', 'awaiting_finalisation']),
  currentAnswer: uintString,
  correctionsUsed: z.int().nonnegative(),
  disputeWindowEndsAt: uintString.nullable(),
  evidenceUri: z.string().nullable(),
});

const solvencyItem = z
  .object({
    market: address,
    balance: uintString.nullable(),
    totalMarketCap: uintString.nullable(),
    difference: z
      .string()
      .regex(/^-?(0|[1-9]\d*)$/)
      .nullable(),
  })
  .refine(({ balance, totalMarketCap, difference }) =>
    balance === null || totalMarketCap === null || difference === null
      ? balance === null && totalMarketCap === null && difference === null
      : /^\d+$/.test(balance) &&
        /^\d+$/.test(totalMarketCap) &&
        /^-?\d+$/.test(difference) &&
        BigInt(balance) - BigInt(totalMarketCap) === BigInt(difference),
  );

const safeTransaction = z.object({
  safe: address,
  questionIds: z.array(hashSchema).min(1).max(10),
  to: address,
  value: z.literal('0'),
  data: hexData,
  operation: z.literal(1),
  safeTxGas: z.literal('0'),
  baseGas: z.literal('0'),
  gasPrice: z.literal('0'),
  gasToken: address,
  refundReceiver: address,
  nonce: uintString,
  safeTxHash: hashSchema,
  previousInvalidated: z.boolean(),
  command: z.string(),
});

const positiveInt = (max: number) =>
  z
    .string()
    .regex(/^[1-9]\d*$/)
    .transform(Number)
    .pipe(z.int().positive().max(max));

const alert = z.object({
  id: z.int().positive(),
  level: z.enum(['info', 'warning', 'critical']),
  type: z.string(),
  subject: z.string(),
  details: z.record(z.string(), z.unknown()),
  firstSeenAt: timestamp,
  lastSeenAt: timestamp,
  count: z.int().positive(),
  lastNotifiedAt: timestamp.nullable(),
  acknowledgedAt: timestamp.nullable(),
  acknowledgedBy: address.nullable(),
});

export const adminErrorSchema = z.object({ error: z.string() });

export const adminEndpoints = {
  nonce: {
    path: '/api/admin/auth/nonce',
    method: 'post',
    body: z.object({ address }),
    response: z.object({
      message: z.string(),
      nonce: z.string().regex(/^[0-9a-f]{32}$/),
      issuedAt: timestamp,
      expiresAt: timestamp,
      chainId: z.int().positive(),
    }),
    errors: [400, 403, 429, 503],
  },
  login: {
    path: '/api/admin/auth/login',
    method: 'post',
    body: z.object({
      message: z.string().min(1).max(4096),
      signature: z
        .string()
        .regex(/^0x(?:[0-9a-fA-F]{128}|[0-9a-fA-F]{130})$/)
        .transform((value) => value as `0x${string}`),
    }),
    response: z.object({ address, expiresAt: timestamp }),
    errors: [400, 401, 403, 429, 503],
  },
  logout: {
    path: '/api/admin/auth/logout',
    method: 'post',
    response: z.object({ revoked: z.literal(true) }),
  },
  session: {
    path: '/api/admin/auth/session',
    method: 'get',
    response: z.object({ address }),
  },
  questions: {
    path: '/api/admin/questions',
    method: 'get',
    query: questionListQuery,
    response: z.object({
      items: z.array(question),
      total: z.number().int().nonnegative().optional(),
      categories: z.array(z.string()).optional(),
    }),
  },
  previewQuestions: {
    path: '/api/admin/questions/preview',
    method: 'post',
    body: batchBody,
    response: batchPreview,
  },
  importQuestions: {
    path: '/api/admin/questions/batch',
    method: 'post',
    body: batchBody,
    response: z.object({ items: z.array(question) }),
    success: [201],
  },
  actOnQuestions: {
    path: '/api/admin/questions/actions',
    method: 'post',
    body: batchActions,
    response: z.object({ ids: z.array(z.uuid()) }),
  },
  questionImageConfig: {
    path: '/api/admin/questions/image',
    method: 'get',
    response: z.object({ enabled: z.boolean() }),
  },
  uploadQuestionImage: {
    path: '/api/admin/questions/image',
    method: 'post',
    binaryBody: {
      mediaTypes: ['image/png', 'image/jpeg', 'image/webp'],
      description: '256×256 像素图片的原始字节，最多 1 MiB。',
    },
    response: z.object({ url: z.url() }),
    success: [201],
    errors: [400, 401, 403, 502, 503],
  },
  createQuestion: {
    path: '/api/admin/questions',
    method: 'post',
    body: questionInputSchema,
    response: question,
    success: [201],
  },
  question: {
    path: '/api/admin/questions/{id}',
    method: 'get',
    params: questionParams,
    response: question,
  },
  updateQuestion: {
    path: '/api/admin/questions/{id}',
    method: 'put',
    params: questionParams,
    body: questionInputSchema,
    response: question,
  },
  deleteQuestion: {
    path: '/api/admin/questions/{id}',
    method: 'delete',
    params: questionParams,
    response: z.object({ id: z.uuid(), deleted: z.literal(true) }),
  },
  previewResolution: {
    path: '/api/admin/resolutions/preview',
    method: 'post',
    body: resolutionInputSchema,
    response: resolutionPreview,
  },
  submitResolution: {
    path: '/api/admin/resolutions',
    method: 'post',
    body: z.object({
      input: resolutionInputSchema,
      confirmation: resolutionConfirmationSchema,
    }),
    response: resolutionResult,
  },
  resolutions: {
    path: '/api/admin/resolutions',
    method: 'get',
    response: z.object({ items: z.array(resolutionMarket) }),
  },
  resolutionStatus: {
    path: '/api/admin/resolutions/status',
    method: 'get',
    query: z.object({ questionId: hashSchema, fingerprint: hashSchema }),
    response: resolutionResult,
    errors: [400, 401, 403, 404, 503],
  },
  solvency: {
    path: '/api/admin/solvency',
    method: 'get',
    response: z.object({
      blockNumber: uintString.nullable(),
      items: z.array(solvencyItem),
    }),
  },
  finalisations: {
    path: '/api/admin/finalisations',
    method: 'get',
    query: z.object({ previousSafeTxHash: hashSchema.optional() }),
    response: z.object({
      transaction: safeTransaction.nullable(),
      previousInvalidated: z.boolean(),
    }),
  },
  alerts: {
    path: '/api/admin/alerts',
    method: 'get',
    query: z.object({
      limit: positiveInt(200).optional(),
      includeAcknowledged: z
        .enum(['true', 'false'])
        .transform((value) => value === 'true')
        .optional(),
    }),
    response: z.object({ items: z.array(alert) }),
  },
  acknowledgeAlert: {
    path: '/api/admin/alerts/{id}/acknowledge',
    method: 'post',
    params: z.object({ id: positiveInt(2_147_483_647) }),
    response: z.object({
      id: z.int().positive(),
      acknowledged: z.literal(true),
    }),
  },
} as const satisfies Record<string, Endpoint>;

const tickSkipped = z
  .array(
    z.object({ step: z.literal('index'), reason: z.literal('lease-occupied') }),
  )
  .optional();
const tickSuccess = z.object({
  status: z.literal('success'),
  lastSuccessfulScheduleAt: timestamp,
  skipped: tickSkipped,
});
const tickBusy = z.object({ status: z.literal('busy') });
const tickFailed = z.object({
  status: z.literal('failed'),
  failed: z.array(z.string()).min(1),
  skipped: tickSkipped,
});

export const cronTickEndpoint = {
  path: '/api/cron/tick',
  method: 'get',
  query: z.object({
    lane: z.string().optional().describe('staging 调度使用 staging'),
  }),
  response: z.discriminatedUnion('status', [tickSuccess, tickBusy, tickFailed]),
  success: [200, 202, 204],
  errors: [401, 403, 503],
  responseByStatus: {
    200: tickSuccess,
    202: tickBusy,
    503: z.union([tickFailed, adminErrorSchema]),
  },
} as const satisfies Endpoint;
