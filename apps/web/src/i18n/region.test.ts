import { NextRequest } from 'next/server.js';
import { afterEach, expect, it, vi } from 'vitest';
import nextConfig from '../../next.config';
import { proxy } from '../proxy';

afterEach(() => vi.unstubAllEnvs());

function request(path: string, country = 'US') {
  return new NextRequest(`https://kismet.test${path}`, {
    headers: { 'x-vercel-ip-country': country, 'accept-language': 'en' },
  });
}

it('受信任地区的受限首页直接改写为协商语言的说明页', () => {
  vi.stubEnv('TRUST_PROXY', 'true');
  vi.stubEnv('ADMIN_ALLOW_RESTRICTED', undefined);
  const response = proxy(request('/'));
  expect(response.headers.get('x-middleware-rewrite')).toBe(
    'https://kismet.test/en/region-restricted',
  );
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(proxy(request('/zh/admin')).headers.get('x-middleware-rewrite')).toBe(
    'https://kismet.test/zh/region-restricted',
  );
});

it('仅信任指定代理并保持 API 与允许地区的原有行为', () => {
  vi.stubEnv('VERCEL', '');
  vi.stubEnv('TRUST_PROXY', 'false');
  expect(proxy(request('/')).headers.get('location')).toBe(
    'https://kismet.test/en',
  );
  vi.stubEnv('TRUST_PROXY', 'true');
  expect(proxy(request('/', 'CA')).headers.get('location')).toBe(
    'https://kismet.test/en',
  );
  expect(proxy(request('/api/users')).headers.get('x-middleware-next')).toBe(
    '1',
  );
});

it('显式关闭全面页面拦截时仍拦截首页及交易入口', () => {
  vi.stubEnv('TRUST_PROXY', 'true');
  vi.stubEnv('RESTRICT_READS', 'false');
  expect(
    proxy(request('/zh/terms')).headers.get('x-middleware-rewrite'),
  ).toBeNull();
  expect(
    proxy(request('/zh/markets/market')).headers.get('x-middleware-rewrite'),
  ).toBe('https://kismet.test/zh/region-restricted');
});

it('显式放行受限地区后台的根路径和子页，其他入口继续拦截', () => {
  vi.stubEnv('TRUST_PROXY', 'true');
  vi.stubEnv('ADMIN_ALLOW_RESTRICTED', 'true');
  for (const path of ['/zh/admin', '/en/admin/alerts'])
    expect(proxy(request(path)).headers.get('x-middleware-rewrite')).toBeNull();
  expect(proxy(request('/admin')).headers.get('location')).toBe(
    'https://kismet.test/en/admin',
  );
  for (const path of ['/en/admin-other', '/en/portfolio'])
    expect(proxy(request(path)).headers.get('x-middleware-rewrite')).toBe(
      'https://kismet.test/en/region-restricted',
    );
});

it('HTTPS 反代后仍改写到 Next 监听的原始来源', () => {
  vi.stubEnv('TRUST_PROXY', 'true');
  const request = new NextRequest('https://127.0.0.1:34472/', {
    headers: {
      host: 'localhost:34473',
      'x-forwarded-host': 'localhost:34473',
      'x-forwarded-proto': 'https',
      'x-vercel-ip-country': 'US',
      'accept-language': 'en',
    },
  });
  expect(nextConfig.skipProxyUrlNormalize).toBe(true);
  // 模拟 Next 在启用 skipProxyUrlNormalize 后向 Proxy 提供的原始 URL。
  Object.defineProperty(request, 'url', { value: 'https://127.0.0.1:34472/' });
  expect(proxy(request).headers.get('x-middleware-rewrite')).toBe(
    'https://127.0.0.1:34472/en/region-restricted',
  );
});
