import { Pool as NeonPool } from '@neondatabase/serverless';
import { Pool as PgPool } from 'pg';
import { afterEach, expect, it, vi } from 'vitest';
import { withDb } from './client';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it.each([
  ['localhost', undefined, PgPool],
  ['127.0.0.1', undefined, PgPool],
  ['[::1]', undefined, PgPool],
  ['example.neon.tech', undefined, NeonPool],
  ['db.internal', 'pg', PgPool],
] as const)('数据库主机 %s、驱动覆盖 %s 时选择对应连接池', async (host, driver, Pool) => {
  // 不执行 SQL，连接池不会搭建数据库连接。
  vi.stubEnv('DATABASE_URL', `postgresql://test@${host}/test`);
  vi.stubEnv('DATABASE_DRIVER', driver);
  const end = vi.spyOn(Pool.prototype, 'end');
  await expect(withDb(async () => '结果')).resolves.toBe('结果');
  await expect(
    withDb(async () => {
      throw new Error('回调抛错');
    }),
  ).rejects.toThrow('回调抛错');
  expect(end).toHaveBeenCalledTimes(2);
  expect(end.mock.instances[0]).toBeInstanceOf(Pool);
  expect(end.mock.instances[1]).not.toBe(end.mock.instances[0]);
});

it('写入回调即使遇到连接类错误也只调用一次', async () => {
  vi.stubEnv('DATABASE_URL', 'postgresql://test@127.0.0.1/test');
  const failure = Object.assign(new Error(), { code: '08006' });
  const write = vi.fn().mockRejectedValue(failure);
  await expect(withDb(write)).rejects.toBe(failure);
  expect(write).toHaveBeenCalledOnce();
});
