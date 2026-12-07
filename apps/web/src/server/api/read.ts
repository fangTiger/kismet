import { and, eq } from 'drizzle-orm';
import type { Endpoint } from 'kismet-api';
import { getDeploymentFromEnv } from 'kismet-sdk';
import type { Address } from 'viem';
import type { z } from 'zod';
import { withDb, type Database } from '../db/client';
import { indexCursor } from '../db/schema';
import { ApiError, apiErrorResponse, contractJson } from './http';
import { MemoryTokenBucket, requestIp } from './memory';

type SchemaOutput<T> = T extends z.ZodType
  ? z.output<T>
  : Record<string, never>;

interface ReadContext<E extends Endpoint> {
  db: Database;
  chainId: number;
  request: Request;
  query: SchemaOutput<E['query']>;
  params: SchemaOutput<E['params']>;
}

const reads = new MemoryTokenBucket();

export function createReadHandler<E extends Endpoint>(
  endpoint: E,
  load: (context: ReadContext<E>) => Promise<unknown>,
  {
    withDb: useDb = withDb,
    chainId: currentChain = (): number => getDeploymentFromEnv().chainId,
    controller: currentController = (): Address =>
      getDeploymentFromEnv().addresses.controller,
    rateLimit = (request: Request) => reads.take(requestIp(request)),
    cacheSeconds = 30,
    staleSeconds = 60,
  } = {},
) {
  return async (request: Request, rawParams: Record<string, string> = {}) => {
    try {
      if (!rateLimit(request))
        throw new ApiError(429, 'rate_limited', '请求过于频繁');
      const search = new URL(request.url).searchParams;
      const attributes = Object.fromEntries(search);
      const query = endpoint.query?.safeParse(attributes);
      const params = endpoint.params?.safeParse(rawParams);
      if (
        search.size !== Object.keys(attributes).length ||
        query?.success === false ||
        params?.success === false
      ) {
        throw new ApiError(400, 'invalid_parameters', '请求参数无效');
      }

      const context = {
        chainId: currentChain(),
        request,
        query: (query?.data ?? {}) as SchemaOutput<E['query']>,
        params: (params?.data ?? {}) as SchemaOutput<E['params']>,
      };
      const minBlock = query?.data?.minBlock;
      const minimum =
        typeof minBlock === 'string' || typeof minBlock === 'bigint'
          ? BigInt(minBlock)
          : undefined;
      // 游标、资产和业务数据从同一数据库快照读取，避免混用不同索引水位。
      const body = await useDb((db) =>
        db.transaction(
          async (tx) => {
            if (minimum !== undefined) {
              const [cursor] = await tx
                .select({ block: indexCursor.blockNumber })
                .from(indexCursor)
                .where(
                  and(
                    eq(indexCursor.chainId, context.chainId),
                    eq(
                      indexCursor.controller,
                      currentController().toLowerCase() as Address,
                    ),
                  ),
                );
              if (!cursor || cursor.block < minimum) {
                throw new ApiError(
                  409,
                  'index_behind',
                  '索引尚未到达请求区块',
                  cursor?.block.toString() ?? null,
                );
              }
            }
            return load({ db: tx, ...context });
          },
          { isolationLevel: 'repeatable read', accessMode: 'read only' },
        ),
      );

      return contractJson(
        endpoint.response,
        body,
        200,
        minimum === undefined
          ? {
              'Cache-Control': `public, s-maxage=${cacheSeconds}, stale-while-revalidate=${staleSeconds}`,
            }
          : undefined,
      );
    } catch (error) {
      return apiErrorResponse(error, 'read-api', endpoint.path);
    }
  };
}
