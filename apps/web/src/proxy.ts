import createMiddleware from 'next-intl/middleware';
import { NextResponse, type NextRequest } from 'next/server';
import { routing } from './i18n/routing';
import { isRestrictedRegion } from './server/users/region';

const localize = createMiddleware(routing);
const regionPage = 'region-restricted';
const publicReadPages = new Set(['terms', 'risk', 'leaderboard', 'xp']);

export function proxy(request: NextRequest) {
  if (/^\/api(?:\/|$)/.test(request.nextUrl.pathname))
    return NextResponse.next();
  const response = localize(request);
  if (!isRestrictedRegion(request)) return response;

  // 复用 next-intl 对路径、语言 Cookie 和浏览器偏好的协商结果。
  const localized = new URL(
    response.headers.get('location') ??
      response.headers.get('x-middleware-rewrite') ??
      request.url,
  );
  const [, locale, ...segments] = localized.pathname.split('/');
  const path = segments.join('/');
  if (
    path === regionPage ||
    (process.env.ADMIN_ALLOW_RESTRICTED === 'true' &&
      segments[0] === 'admin') ||
    (process.env.RESTRICT_READS === 'false' &&
      (publicReadPages.has(path) ||
        (segments[0] === 'xp' &&
          (segments[1] === 'share' || segments[1] === 'card'))))
  )
    return response;

  const target = new URL(request.url);
  target.pathname = `/${locale}/${regionPage}`;
  target.search = '';
  const blocked = NextResponse.rewrite(target, {
    headers: { 'Cache-Control': 'private, no-store' },
  });
  for (const cookie of response.cookies.getAll()) blocked.cookies.set(cookie);
  return blocked;
}

export const config = {
  matcher: ['/((?!api(?:/|$)|_next(?:/|$)|_vercel(?:/|$)|.*\\..*).*)'],
};
