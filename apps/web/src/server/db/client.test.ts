import { Pool } from '@neondatabase/serverless';
import { afterEach, expect, it, vi } from 'vitest';
import { withDb } from './client';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it('每次请求各建一个连接池，成功或抛错均关闭', async () => {
  // 不执行 SQL，连接池不会搭建数据库连接。
  vi.stubEnv('DATABASE_URL', 'postgresql://test@127.0.0.1/test');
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
