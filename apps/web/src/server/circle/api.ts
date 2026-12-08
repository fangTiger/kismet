import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { ApiError } from '../api/http';
import {
  circleChallenge,
  circleTokens,
  circleTransactionLookup,
} from 'kismet-api';

export class CircleApiError extends Error {
  constructor(
    readonly status: number,
    readonly code?: number,
  ) {
    super('Circle 请求失败');
    this.name = 'CircleApiError';
  }
}

const wallet = z.object({
  id: z.string(),
  address: z.string(),
  blockchain: z.string(),
  accountType: z.string().optional(),
});
const transaction = circleTransactionLookup.partial({ id: true }).extend({
  walletId: z.string(),
  refId: z.string().nullish(),
  txHash: circleTransactionLookup.shape.txHash.nullish(),
  errorReason: z.string().nullish(),
});

export function createCircleApi(
  apiKey: string | undefined,
  http: typeof fetch = fetch,
) {
  async function request<T extends z.ZodType>(
    path: string,
    schema: T,
    { body, userToken }: { body?: object; userToken?: string } = {},
  ): Promise<z.output<T>> {
    if (!apiKey)
      throw new ApiError(503, 'circle_unavailable', 'Circle 钱包暂不可用');
    const headers = new Headers({ Authorization: `Bearer ${apiKey}` });
    if (body) headers.set('Content-Type', 'application/json');
    if (userToken) headers.set('X-User-Token', userToken);
    const response = await http(`https://api.circle.com/v1/w3s${path}`, {
      method: body ? 'POST' : 'GET',
      headers,
      ...(body && { body: JSON.stringify(body) }),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    const result: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const rawCode = z.object({ code: z.number().int() }).safeParse(result);
      throw new CircleApiError(response.status, rawCode.data?.code);
    }
    const envelope = z.object({ data: z.unknown() }).safeParse(result);
    const parsed = schema.safeParse(envelope.data?.data);
    if (!parsed.success) throw new CircleApiError(502);
    return parsed.data;
  }

  function bindToken(token: string, tokenHash: string, expiresAt: number) {
    if (!apiKey)
      throw new ApiError(503, 'circle_unavailable', 'Circle 钱包暂不可用');
    const mac = createHmac('sha256', apiKey)
      .update(
        JSON.stringify([
          'kismet-circle-session-v1',
          tokenHash,
          expiresAt,
          token,
        ]),
      )
      .digest('hex');
    return `${expiresAt}.${mac}`;
  }

  return {
    bindToken,
    acceptsToken(token: string, tokenHash: string, binding: string, now: Date) {
      if (token.length > 4096 || !/^\d{13}\.[a-f0-9]{64}$/.test(binding))
        return false;
      const expiresAt = Number(binding.split('.')[0]);
      return (
        expiresAt > now.getTime() &&
        timingSafeEqual(
          Buffer.from(binding),
          Buffer.from(bindToken(token, tokenHash, expiresAt)),
        )
      );
    },
    createUser: (userId: string) =>
      request('/users', z.object({ id: z.string() }), { body: { userId } }),
    tokens: (userId: string) =>
      request('/users/token', circleTokens, { body: { userId } }),
    initialize: (userToken: string, idempotencyKey: string) =>
      request('/user/initialize', circleChallenge, {
        userToken,
        body: {
          idempotencyKey,
          accountType: 'EOA',
          blockchains: ['ARC-TESTNET'],
        },
      }),
    wallets: (userToken: string) =>
      request('/wallets', z.object({ wallets: z.array(wallet) }), {
        userToken,
      }),
    contract: (userToken: string, body: object) =>
      request('/user/transactions/contractExecution', circleChallenge, {
        userToken,
        body,
      }),
    signMessage: (userToken: string, walletId: string, message: string) =>
      request('/user/sign/message', circleChallenge, {
        userToken,
        body: { walletId, message, encodedByHex: false },
      }),
    challengeStatus: async (userToken: string, id: string) => {
      const data = await request(
        `/user/challenges/${encodeURIComponent(id)}`,
        z.object({
          challenge: z.object({ status: z.string() }),
        }),
        { userToken },
      );
      return data.challenge.status;
    },
    transaction: (userToken: string, id: string) =>
      request(
        `/transactions/${encodeURIComponent(id)}`,
        z.object({ transaction }),
        { userToken },
      ),
    transactionsByRef: (userToken: string, refId: string, walletId: string) =>
      request(
        `/transactions?${new URLSearchParams({ refId, walletIds: walletId })}`,
        z.object({ transactions: z.array(transaction) }),
        { userToken },
      ),
  };
}

export type CircleApi = ReturnType<typeof createCircleApi>;
