import { z } from 'zod';
import { hashSchema, uintString, type Endpoint } from './common.js';

const indexed = z.object({
  status: z.literal('indexed'),
  blockNumber: uintString,
});
const queued = z.object({
  status: z.literal('queued'),
  blockNumber: uintString.nullable(),
  receiptBlockNumber: uintString,
});
const receiptStatus = z.discriminatedUnion('status', [indexed, queued]);

export const receiptEndpoints = {
  submit: {
    path: '/api/index/receipt',
    method: 'post',
    body: z.object({ txHash: hashSchema }),
    response: receiptStatus,
    success: [200, 202],
    responseByStatus: { 200: indexed, 202: queued },
    errors: [400, 403, 429, 451, 503],
  },
  status: {
    path: '/api/index/receipt/{hash}',
    method: 'get',
    params: z.object({ hash: hashSchema }),
    response: receiptStatus,
    errors: [400, 404, 429, 503],
  },
} as const satisfies Record<string, Endpoint>;
