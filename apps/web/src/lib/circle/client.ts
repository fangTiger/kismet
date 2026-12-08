import { apiErrorSchema } from 'kismet-api';
import type { z } from 'zod';
import { TradeFailure, type TradeIssue } from '../trade/errors';

export class CircleRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code?: string,
  ) {
    super(`Circle HTTP ${status}`);
  }
}

export async function circleRequest<T extends z.ZodType>(
  path: string,
  schema: T,
  body?: object,
  auth?: { userToken: string; binding: string },
): Promise<z.output<T>> {
  const response = await fetch(`/api/circle/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      ...(body && { 'Content-Type': 'application/json' }),
      ...(auth && {
        'X-Kismet-Circle-Token': auth.userToken,
        'X-Kismet-Circle-Binding': auth.binding,
      }),
    },
    ...(body && { body: JSON.stringify(body) }),
    cache: 'no-store',
    signal: AbortSignal.timeout(30_000),
  });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok)
    throw new CircleRequestError(
      response.status,
      apiErrorSchema.safeParse(data).data?.error,
    );
  return schema.parse(data);
}

const supportedIssues = new Set<TradeIssue>([
  'slippage',
  'belowMinimum',
  'aboveMaximum',
  'marketLimit',
  'upcoming',
  'closed',
  'paused',
  'balance',
  'outcomeBalance',
  'allowance',
  'gas',
  'belowTick',
  'unsupportedMarket',
  'walletChanged',
]);

export function circleTradeFailure(error: unknown) {
  if (!(error instanceof CircleRequestError)) return error;
  if (error.status === 401) return new TradeFailure('circleSessionExpired');
  if (error.status === 429 || error.status >= 500)
    return new TradeFailure('network');
  const issue = error.code as TradeIssue;
  return new TradeFailure(supportedIssues.has(issue) ? issue : 'failed');
}
