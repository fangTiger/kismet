import {
  adminEndpoints,
  adminErrorSchema,
  type RequestBody,
  type ResponseBody,
} from 'kismet-api';

type Endpoints = typeof adminEndpoints;
type Name = keyof Endpoints;
export type AdminResult<K extends Name> = ResponseBody<Endpoints[K]>;
export type AdminInput<K extends Name> = Endpoints[K] extends {
  body: import('zod').ZodType;
}
  ? RequestBody<Endpoints[K]>
  : never;

export class AdminApiError extends Error {
  constructor(
    readonly status: number,
    readonly detail?: string,
  ) {
    super(`HTTP ${status}`);
  }
}

export async function adminApi<K extends Name>(
  name: K,
  {
    id,
    query,
    body,
  }: {
    id?: string | number;
    query?: Record<string, string>;
    body?: AdminInput<K>;
  } = {},
): Promise<AdminResult<K>> {
  const endpoint = adminEndpoints[name];
  const path =
    id === undefined
      ? endpoint.path
      : endpoint.path.replace('{id}', encodeURIComponent(id));
  const search = query ? `?${new URLSearchParams(query)}` : '';
  const response = await fetch(path + search, {
    method: endpoint.method.toUpperCase(),
    cache: 'no-store',
    signal: AbortSignal.timeout(55_000),
    ...(body && {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  });
  const data: unknown = await response.json().catch(() => undefined);
  if (!response.ok)
    throw new AdminApiError(
      response.status,
      adminErrorSchema.safeParse(data).data?.error,
    );
  return endpoint.response.parse(data) as AdminResult<K>;
}
