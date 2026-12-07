import { getDeploymentFromEnv } from 'kismet-sdk';
import { logServerError } from 'kismet-sdk/server';
import { isAddress, type Address } from 'viem';
import { createArcServerClient } from '../arc-rpc';
import { withDb } from '../db/client';
import {
  adminError,
  createAdminAuth,
  type AdminContext,
  type AdminReadOptions,
} from './auth';

function currentAuth() {
  const uri = process.env.ADMIN_SIWE_URI;
  if (!uri) throw new Error('缺少后台 SIWE URI');
  const allowlist = (process.env.ADMIN_ALLOWED_ADDRESSES ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (!allowlist.every((entry) => isAddress(entry)))
    throw new Error('后台地址白名单含无效地址');
  const { chainId } = getDeploymentFromEnv();
  const rpc = createArcServerClient();
  return createAdminAuth(withDb, {
    uri,
    chainId,
    allowlist: allowlist as Address[],
    getCode: (address) => rpc.getCode({ address }),
  });
}

async function withAuth(
  operation: string,
  action: (auth: ReturnType<typeof currentAuth>) => Promise<Response>,
) {
  const environment = process.env.VERCEL_ENV;
  if (
    environment === 'development' ||
    (environment === 'preview' &&
      process.env.VERCEL_GIT_COMMIT_REF !== 'staging')
  )
    return adminError(403, '当前部署未开放后台');
  try {
    return await action(currentAuth());
  } catch (error) {
    logServerError('admin-api', operation, error, { responseStatus: 503 });
    return adminError(503, '后台服务暂时不可用');
  }
}

export function adminNonce(request: Request) {
  return withAuth('nonce', (auth) => auth.nonce(request));
}

export function adminLogin(request: Request) {
  return withAuth('login', (auth) => auth.login(request));
}

export function adminLogout(request: Request) {
  return withAuth('logout', (auth) => auth.logout(request));
}

export function withAdmin(
  request: Request,
  action: (context: AdminContext) => Promise<Response>,
  options?: AdminReadOptions,
) {
  return withAuth('protect', (auth) => auth.protect(request, action, options));
}
