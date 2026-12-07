import { createOpenApiDocument } from 'kismet-api/openapi';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { withDb } from '../../../../server/db/client';
import { GET } from './route';

vi.mock('../../../../server/db/client', () => ({ withDb: vi.fn() }));

const secret = 'test-cron-secret';

function request(query: string, token?: string) {
  return new Request(`https://example.test/api/cron/tick${query}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

beforeEach(() => {
  vi.stubEnv('CRON_SECRET', secret);
  vi.mocked(withDb).mockResolvedValue({ status: 'busy' });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it.each([
  ['production', undefined, '?lane=staging'],
  ['preview', 'staging', ''],
  ['preview', 'feature', '?lane=other'],
])('%s 部署跳过错 lane 的请求', async (environment, branch, query) => {
  vi.stubEnv('VERCEL_ENV', environment);
  vi.stubEnv('VERCEL_GIT_COMMIT_REF', branch);
  const response = await GET(request(query, secret));
  expect(response.status).toBe(204);
  expect(await response.text()).toBe('');
  expect(withDb).not.toHaveBeenCalled();
});

it.each([
  ['production', undefined, ''],
  ['preview', 'staging', '?lane=staging'],
])(
  '%s 部署对正确 lane 仍要求 Bearer 凭据',
  async (environment, branch, query) => {
    vi.stubEnv('VERCEL_ENV', environment);
    vi.stubEnv('VERCEL_GIT_COMMIT_REF', branch);
    expect((await GET(request(query))).status).toBe(401);
    expect((await GET(request(query, 'wrong'))).status).toBe(401);
    expect(withDb).not.toHaveBeenCalled();
    expect((await GET(request(query, secret))).status).toBe(202);
    expect(withDb).toHaveBeenCalledOnce();
  },
);

it('普通 Preview 即使请求 staging lane 也无权执行', async () => {
  vi.stubEnv('VERCEL_ENV', 'preview');
  vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'feature');
  expect((await GET(request('?lane=staging', secret))).status).toBe(403);
  expect(withDb).not.toHaveBeenCalled();
});

it('索引租约占用的跳过原因由调度响应返回', async () => {
  vi.stubEnv('VERCEL_ENV', 'production');
  const result = {
    status: 'success',
    lastSuccessfulScheduleAt: '2026-08-10T10:00:00.000Z',
    skipped: [{ step: 'index', reason: 'lease-occupied' }],
  };
  vi.mocked(withDb).mockResolvedValue(result);
  const response = await GET(request('', secret));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(result);
});

it('调度契约声明 lane 和空响应 204', () => {
  const operation = createOpenApiDocument().paths?.['/api/cron/tick']?.get;
  expect(operation?.parameters).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: 'lane', in: 'query' }),
    ]),
  );
  expect(operation?.responses?.['204']).toEqual({ description: '已跳过调度' });
});

it('调度入口捕获上游异常并仅记录脱敏后的结构化摘要', async () => {
  vi.stubEnv('VERCEL_ENV', 'production');
  vi.mocked(withDb).mockRejectedValueOnce(
    Object.assign(
      new Error(
        'rate limit exceeded at https://me:secret@rpc.test/v2/secret?token=secret',
      ),
      { code: -32005, status: 429 },
    ),
  );
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    expect((await GET(request('', secret))).status).toBe(503);
    expect(log).toHaveBeenCalledOnce();
    expect(JSON.parse(log.mock.calls[0][0])).toMatchObject({
      scope: 'schedule',
      operation: 'tick',
      errorName: 'Error',
      rpcCode: -32005,
      httpStatus: 429,
      responseStatus: 503,
    });
    expect(log.mock.calls[0][0]).not.toMatch(/secret|rpc\.test/);
  } finally {
    log.mockRestore();
  }
});
