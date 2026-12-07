import createMiddleware from 'next-intl/middleware';
import type { NextRequest } from 'next/server';
import { routing } from './i18n/routing';

const localize = createMiddleware(routing);

export function proxy(request: NextRequest) {
  // F5 在此接入地区策略。涉及写接口时同步扩展匹配范围。
  return localize(request);
}

export const config = {
  matcher: ['/((?!api(?:/|$)|_next(?:/|$)|_vercel(?:/|$)|.*\\..*).*)'],
};
