import {
  extendZodWithOpenApi,
  OpenAPIRegistry,
  OpenApiGeneratorV31,
} from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { adminEndpoints, adminErrorSchema, cronTickEndpoint } from './admin.js';
import { blitzEndpoints } from './blitz.js';
import { circleEndpoints } from './circle.js';
import { apiErrorSchema, type Endpoint } from './common.js';
import { readEndpoints } from './read.js';
import { receiptEndpoints } from './receipt.js';
import { rpcEndpoint, rpcErrorSchema } from './rpc.js';
import { userWriteEndpoints } from './user-write.js';

const descriptions: Record<number, string> = {
  200: '成功',
  201: '已创建',
  202: '已接受',
  204: '已跳过调度',
  400: '请求无效',
  401: '需要认证或签名无效',
  403: '权限不足或当前部署只读',
  404: '记录不存在',
  409: '索引水位不足或状态冲突',
  429: '请求过于频繁',
  451: '受限地区',
  502: '上游服务暂时不可用',
  503: '服务暂时不可用',
};

export function createOpenApiDocument(): ReturnType<
  OpenApiGeneratorV31['generateDocument']
> {
  extendZodWithOpenApi(z);
  const registry = new OpenAPIRegistry();
  registry.registerComponent('securitySchemes', 'adminSession', {
    type: 'apiKey',
    in: 'cookie',
    name: '__Host-kismet_admin',
  });
  registry.registerComponent('securitySchemes', 'circleSession', {
    type: 'apiKey',
    in: 'cookie',
    name: '__Host-kismet-circle',
  });
  registry.registerComponent('securitySchemes', 'cronSecret', {
    type: 'http',
    scheme: 'bearer',
  });

  function register(
    operationId: string,
    endpoint: Endpoint,
    tag: string,
    defaultErrors: readonly number[],
    errorSchema: z.ZodType,
    security?: Record<string, string[]>[],
  ) {
    const {
      path,
      method,
      description,
      params,
      query,
      body,
      binaryBody,
      response,
      responseByStatus,
      responseMediaType,
      retryAfterStatuses,
    } = endpoint;
    const json = (schema: z.ZodType) => ({ 'application/json': { schema } });
    const responseHeaders = (status: number) =>
      retryAfterStatuses?.includes(status)
        ? {
            headers: {
              'Retry-After': {
                schema: { type: 'integer' as const },
                description: '重试间隔（秒）',
              },
            },
          }
        : {};
    const requestBody = binaryBody
      ? {
          required: true,
          description: binaryBody.description,
          content: Object.fromEntries(
            binaryBody.mediaTypes.map((mediaType) => [
              mediaType,
              {
                schema: { type: 'string' as const, format: 'binary' },
              },
            ]),
          ),
        }
      : body
        ? { required: true, content: json(body) }
        : undefined;
    const success = (endpoint.success ?? [200]).map(
      (status) =>
        [
          status,
          {
            description: descriptions[status],
            ...responseHeaders(status),
            ...(status !== 204 && {
              content: responseMediaType
                ? {
                    [responseMediaType]: {
                      schema: responseByStatus?.[status] ?? response,
                    },
                  }
                : json(responseByStatus?.[status] ?? response),
            }),
          },
        ] as const,
    );
    const errors = (endpoint.errors ?? defaultErrors).map(
      (status) =>
        [
          status,
          {
            description: descriptions[status],
            ...responseHeaders(status),
            content: json(responseByStatus?.[status] ?? errorSchema),
          },
        ] as const,
    );
    registry.registerPath({
      operationId,
      path,
      method,
      description,
      tags: [tag],
      security,
      request: {
        params,
        query,
        body: requestBody,
      },
      responses: Object.fromEntries([...success, ...errors]),
    });
  }

  for (const [name, endpoint] of Object.entries(blitzEndpoints))
    register(`blitz_${name}`, endpoint, 'Blitz 读 API', [], apiErrorSchema);
  for (const [name, endpoint] of Object.entries(readEndpoints))
    register(
      `read_${name}`,
      endpoint,
      '读 API',
      [400, 404, 409, 429, 503],
      apiErrorSchema,
    );
  for (const [name, endpoint] of Object.entries(userWriteEndpoints))
    register(
      `user_${name}`,
      endpoint,
      '用户写 API',
      [400, 401, 403, 404, 409, 429, 451, 503],
      apiErrorSchema,
    );
  for (const [name, endpoint] of Object.entries(circleEndpoints)) {
    const security: Record<string, string[]>[] | undefined =
      name === 'recover'
        ? undefined
        : name === 'session' || name === 'logout'
          ? [{}, { circleSession: [] }]
          : [{ circleSession: [] }];
    register(
      `circle_${name}`,
      endpoint,
      'Circle 钱包',
      [],
      apiErrorSchema,
      security,
    );
  }
  for (const [name, endpoint] of Object.entries(adminEndpoints)) {
    const security =
      name === 'nonce' || name === 'login' ? undefined : [{ adminSession: [] }];
    register(
      `admin_${name}`,
      endpoint,
      '运营后台',
      [400, 401, 403, 404, 409, 503],
      adminErrorSchema,
      security,
    );
  }
  for (const [name, endpoint] of Object.entries(receiptEndpoints))
    register(`receipt_${name}`, endpoint, '回执索引', [], apiErrorSchema);
  register('rpc', rpcEndpoint, '只读 RPC', [], rpcErrorSchema);
  register('cron_tick', cronTickEndpoint, '调度', [], adminErrorSchema, [
    { cronSecret: [] },
  ]);

  return new OpenApiGeneratorV31(registry.definitions).generateDocument({
    openapi: '3.1.0',
    info: { title: 'Kismet 链下服务 API', version: '1.0.0' },
  });
}
