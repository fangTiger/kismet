import type { Address } from 'viem';
import { ApiError } from '../api/http';
import { requestIp } from '../api/memory';
import type { Database } from '../db/client';
import { takeRateLimit } from '../db/rate-limit';

export interface WritePolicy {
  restrictedCountries?: readonly string[];
  ipLimit?: number;
  addressLimit?: number;
  canWrite?: () => boolean;
}

export function writeDeploymentEnabled() {
  return (
    process.env.VERCEL_ENV !== 'preview' ||
    process.env.VERCEL_GIT_COMMIT_REF === 'staging'
  );
}

function configuredCountries() {
  const configured = (process.env.RESTRICTED_COUNTRIES ?? 'US').trim();
  if (configured === '') return [];
  const countries = configured
    .split(',')
    .map((value) => value.trim().toUpperCase());
  if (countries.some((country) => !/^[A-Z]{2}$/.test(country)))
    throw new RangeError('RESTRICTED_COUNTRIES 必须是逗号分隔的两位国家代码');
  return countries;
}

export function checkWritePolicy(request: Request, policy: WritePolicy = {}) {
  const country = request.headers
    .get('x-vercel-ip-country')
    ?.trim()
    .toUpperCase();
  if (
    country &&
    (policy.restrictedCountries ?? configuredCountries()).includes(country)
  )
    throw new ApiError(451, 'restricted_region', '该地区暂不开放写入服务');
  if (policy.canWrite && !policy.canWrite())
    throw new ApiError(403, 'read_only_deployment', '当前部署只开放查询');
}

export async function limitWrite(
  db: Database,
  chainId: number,
  scope: string,
  actor: { request: Request } | { address: Address },
  now: Date,
  { ipLimit = 30, addressLimit = 10 }: WritePolicy = {},
) {
  const byIp = 'request' in actor;
  const limit = byIp ? ipLimit : addressLimit;
  const subject = byIp ? requestIp(actor.request) : actor.address.toLowerCase();
  const key = `user:${chainId}:${scope}:${byIp ? 'ip' : 'address'}`;
  if (!(await takeRateLimit(db, key, subject, now, limit)))
    throw new ApiError(429, 'rate_limited', '请求过于频繁');
}
