import { createHash, timingSafeEqual } from 'node:crypto';
import { adminErrorSchema, cronTickEndpoint } from 'kismet-api';
import { logServerError } from 'kismet-sdk/server';
import { contractJson } from '../../../../server/api/http';
import { withDb } from '../../../../server/db/client';
import { canWriteOperations } from '../../../../server/operations/runtime';
import { runSchedule } from '../../../../server/operations/scheduler';

export const runtime = 'nodejs';
export const maxDuration = 300;

export async function GET(request: Request) {
  const environment = process.env.VERCEL_ENV;
  const stagingLane =
    new URL(request.url).searchParams.get('lane') === 'staging';
  if (
    (environment === 'production' && stagingLane) ||
    (environment === 'preview' && !stagingLane)
  )
    return new Response(null, { status: 204 });

  const secret = process.env.CRON_SECRET;
  const authorization = request.headers.get('authorization');
  const digest = (value: string) => createHash('sha256').update(value).digest();
  if (
    !secret ||
    !authorization ||
    !timingSafeEqual(digest(authorization), digest(`Bearer ${secret}`))
  )
    return contractJson(adminErrorSchema, { error: '调度鉴权失败' }, 401);
  if (!canWriteOperations())
    return contractJson(adminErrorSchema, { error: '当前部署未启用调度' }, 403);

  try {
    const result = await withDb(runSchedule);
    const status =
      result.status === 'failed' ? 503 : result.status === 'busy' ? 202 : 200;
    return contractJson(cronTickEndpoint.response, result, status);
  } catch (error) {
    logServerError('schedule', 'tick', error, { responseStatus: 503 });
    return contractJson(adminErrorSchema, { error: '调度暂时不可用' }, 503);
  }
}
