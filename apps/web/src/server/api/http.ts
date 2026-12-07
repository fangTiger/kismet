import { apiErrorSchema } from 'kismet-api';
import { logServerError } from 'kismet-sdk/server';
import type { z } from 'zod';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly indexedBlock?: string | null,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function contractJson(
  schema: z.ZodType,
  body: unknown,
  status = 200,
  headers?: HeadersInit,
) {
  // 校验实际 JSON 表示，避免 Date 或 bigint 让接口偏离共享契约。
  const wire: unknown = JSON.parse(
    JSON.stringify(body, (_, value: unknown) =>
      typeof value === 'bigint' ? value.toString() : value,
    ),
  );
  const responseHeaders = new Headers(headers);
  if (!responseHeaders.has('Cache-Control'))
    responseHeaders.set('Cache-Control', 'no-store');
  return Response.json(schema.parse(wire), {
    status,
    headers: responseHeaders,
  });
}

export function apiErrorResponse(
  error: unknown,
  scope: string,
  operation: string,
  failure = error instanceof ApiError
    ? error
    : new ApiError(503, 'unavailable', '服务暂时不可用'),
) {
  logServerError(scope, operation, error, {
    responseStatus: failure.status,
    database:
      scope === 'read-api' &&
      !(error instanceof ApiError) &&
      !(error instanceof Error && error.name === 'ZodError'),
    level: failure.status >= 500 ? 'error' : 'warn',
  });
  return contractJson(
    apiErrorSchema,
    {
      error: failure.code,
      message: failure.message,
      indexedBlock: failure.indexedBlock,
    },
    failure.status,
    failure.status === 429 ? { 'Retry-After': '1' } : undefined,
  );
}
