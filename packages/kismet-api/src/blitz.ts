import { z } from 'zod';
import {
  addressSchema,
  hashSchema,
  uint256String,
  type Endpoint,
} from './common.js';

const snapshotTime = z
  .number()
  .int()
  .nonnegative()
  .refine((t) => t % 60 === 0);
const signatureSchema = z.object({
  signer: addressSchema,
  signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/),
});
const baseSnapshot = z.object({
  t: snapshotTime,
  evidenceHash: hashSchema,
  evidence: z.string(),
  signatures: z.array(signatureSchema).min(1),
  domain: z.object({
    name: z.literal('KismetBlitz'),
    version: z.literal('1'),
    chainId: z.number().int().positive(),
    verifyingContract: addressSchema,
  }),
});
export const blitzSnapshotSchema = z.discriminatedUnion('kind', [
  baseSnapshot.extend({
    kind: z.literal('snapshot'),
    prices: z.tuple([uint256String, uint256String, uint256String]),
  }),
  baseSnapshot.extend({ kind: z.literal('void') }),
]);
const pendingSnapshot = z.object({ status: z.literal('pending') });

export const blitzEndpoints = {
  snapshot: {
    method: 'get',
    path: '/api/blitz/snapshots/{t}',
    params: z.object({ t: z.string().regex(/^(0|[1-9]\d{0,15})$/) }),
    response: blitzSnapshotSchema,
    responseByStatus: { 202: pendingSnapshot },
    success: [200, 202],
    errors: [400, 429, 503],
    retryAfterStatuses: [202, 429],
  },
  evidence: {
    method: 'get',
    path: '/api/blitz/evidence/{rawKeccak}',
    params: z.object({ rawKeccak: hashSchema }),
    response: z.string(),
    responseMediaType: 'text/plain',
    errors: [400, 404, 429, 503],
    retryAfterStatuses: [429],
  },
} as const satisfies Record<string, Endpoint>;
