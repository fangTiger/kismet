import {
  apiErrorSchema,
  readEndpoints,
  type ReadResponse,
  type RequestParams,
  type RequestQuery,
} from 'kismet-api';

type ReadName = keyof typeof readEndpoints;
type Options<Name extends ReadName> = {
  params?: RequestParams<(typeof readEndpoints)[Name]>;
  query?: RequestQuery<(typeof readEndpoints)[Name]>;
  signal?: AbortSignal;
};

export class ReadApiError extends Error {
  constructor(
    readonly status: number,
    readonly code?: string,
  ) {
    super(`HTTP ${status}`);
  }
}

export async function readApi<Name extends ReadName>(
  name: Name,
  { params, query, signal }: Options<Name> = {},
): Promise<ReadResponse<Name>> {
  const endpoint = readEndpoints[name];
  const path = endpoint.path.replace(/\{(\w+)\}/g, (_, key: string) => {
    const value = (params as Record<string, string> | undefined)?.[key];
    if (!value) throw new Error(`缺少路由参数 ${key}`);
    return encodeURIComponent(value);
  });
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined) search.set(key, String(value));
  }
  const url = search.size ? `${path}?${search}` : path;
  const response = await fetch(url, {
    signal,
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) {
    const error = apiErrorSchema.safeParse(
      await response.json().catch(() => null),
    );
    throw new ReadApiError(response.status, error.data?.error);
  }
  return endpoint.response.parse(await response.json()) as ReadResponse<Name>;
}
