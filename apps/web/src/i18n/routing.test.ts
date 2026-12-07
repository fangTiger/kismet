import { NextRequest } from 'next/server.js';
import { expect, it } from 'vitest';
import { config, proxy } from '../proxy';

it('无可用语言时回退中文，并按浏览器语言与用户选择重定向', () => {
  const root = 'https://kismet.test/';
  const cases = [
    [{ 'accept-language': 'fr' }, '/zh'],
    [{ 'accept-language': 'en-US,en;q=0.8' }, '/en'],
    [{ 'accept-language': 'en', cookie: 'NEXT_LOCALE=zh' }, '/zh'],
  ] as const;
  for (const [headers, path] of cases) {
    expect(
      proxy(new NextRequest(root, { headers })).headers.get('location'),
    ).toBe(new URL(path, root).href);
  }
  const response = proxy(
    new NextRequest(`${root}en/markets/question`, {
      headers: { 'accept-language': 'zh' },
    }),
  );
  expect(response.headers.get('set-cookie')).toMatch(/NEXT_LOCALE=en/);
});

it('仅匹配页面，API 与框架资源跳过语言检测', () => {
  const pattern = new RegExp(`^${config.matcher[0]}$`);
  for (const path of [
    '/api',
    '/api/status',
    '/api/rpc',
    '/_next/static/app.js',
    '/favicon.ico',
  ]) {
    expect(pattern.test(path), path).toBe(false);
  }
  expect(pattern.test('/')).toBe(true);
  expect(pattern.test('/en/markets/question')).toBe(true);
});
