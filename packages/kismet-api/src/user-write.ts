import { z } from 'zod';
import {
  addressSchema,
  hashSchema,
  uintString,
  type Endpoint,
} from './common.js';

const inviteCode = z.string().regex(/^[A-Za-z0-9_-]{8,32}$/);
const nonce = z.string().regex(/^[a-f0-9]{32}$/);
const chainId = z.int().positive();
const dateTime = z.iso.datetime();
const signature = z
  .string()
  .regex(/^0x(?:[a-fA-F0-9]{2}){1,8192}$/)
  .transform((value) => value as `0x${string}`);
const terms = {
  version: z.string().regex(/^[a-zA-Z0-9._-]{1,64}$/),
  contentHash: hashSchema,
};
const authorization = z.object({
  address: addressSchema,
  chainId,
  nonce,
  signature,
});
const inviteCodeResult = z.object({ code: inviteCode });

export const userWriteEndpoints = {
  requestNonce: {
    path: '/api/user/nonce',
    method: 'post',
    body: z.discriminatedUnion('purpose', [
      z.object({ address: addressSchema, purpose: z.literal('invite_code') }),
      z.object({
        address: addressSchema,
        purpose: z.literal('invite_bind'),
        code: inviteCode,
      }),
      z.object({
        address: addressSchema,
        purpose: z.literal('terms_consent'),
        ...terms,
      }),
    ]),
    response: z.object({
      nonce,
      chainId,
      message: z.string(),
      expiresAt: dateTime,
    }),
    errors: [400, 403, 429, 451, 503],
  },
  generateInviteCode: {
    path: '/api/user/invite/code',
    method: 'post',
    body: authorization,
    response: inviteCodeResult,
    errors: [400, 401, 403, 409, 429, 451, 503],
  },
  bindInvite: {
    path: '/api/user/invite/bind',
    method: 'post',
    body: authorization.extend({ code: inviteCode }),
    response: z.object({
      code: inviteCode,
      inviter: addressSchema,
      bindingBlock: uintString,
    }),
    errors: [400, 401, 403, 404, 409, 429, 451, 503],
  },
  acceptTerms: {
    path: '/api/user/terms',
    method: 'post',
    body: authorization.extend(terms),
    response: z.object({ ...terms, acceptedAt: dateTime }),
    errors: [400, 401, 403, 409, 429, 451, 503],
  },
  claimBadge: {
    path: '/api/user/badge/claim',
    method: 'post',
    body: z.object({ address: addressSchema }),
    response: z.object({
      badgeType: uintString,
      expiry: uintString,
      signature,
    }),
    errors: [400, 403, 409, 429, 451, 503],
  },
} as const satisfies Record<string, Endpoint>;

export type UserWriteRequest<K extends keyof typeof userWriteEndpoints> =
  z.input<(typeof userWriteEndpoints)[K]['body']>;
export type UserWriteResponse<K extends keyof typeof userWriteEndpoints> =
  z.output<(typeof userWriteEndpoints)[K]['response']>;
