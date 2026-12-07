import { afterEach, expect, it, vi } from 'vitest';
import { localInput, utcInput } from './question-time';

afterEach(() => vi.unstubAllEnvs());

it('只修改题目其他字段时保留夏令时回拨区间的原始 UTC 时间', () => {
  vi.stubEnv('TZ', 'America/Los_Angeles');
  const existing = '2027-11-07T09:30:00.000Z';
  expect(localInput(existing)).toBe('2027-11-07T01:30:00');
  expect(utcInput('2027-11-07T01:30', existing)).toBe(existing);
  expect(utcInput('2027-11-07T03:30', existing)).toBe(
    '2027-11-07T11:30:00.000Z',
  );
});

it('拒绝夏令时跳过的本地时段', () => {
  vi.stubEnv('TZ', 'America/Los_Angeles');
  expect(utcInput('2027-03-14T02:30')).toBe('');
});
