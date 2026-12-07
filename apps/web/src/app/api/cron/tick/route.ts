import { createHash, timingSafeEqual } from 'node:crypto';
import { withDb } from '../../../../server/db/client';
import { canWriteOperations } from '../../../../server/operations/runtime';
import { runSchedule } from '../../../../server/operations/scheduler';

export const runtime = 'nodejs';
export const maxDuration = 300;

export async function GET(request: Request) {
  const headers = { 'Cache-Control': 'no-store' };
  const secret = process.env.CRON_SECRET;
  const authorization = request.headers.get('authorization');
  const digest = (value: string) => createHash('sha256').update(value).digest();
  if (
    !secret ||
    !authorization ||
    !timingSafeEqual(digest(authorization), digest(`Bearer ${secret}`))
  )
    return Response.json({ error: '调度鉴权失败' }, { status: 401, headers });
  if (!canWriteOperations())
    return Response.json(
      { error: '当前部署未启用调度' },
      { status: 403, headers },
    );

  try {
    const result = await withDb(runSchedule);
    const status =
      result.status === 'failed' ? 503 : result.status === 'busy' ? 202 : 200;
    return Response.json(result, { status, headers });
  } catch {
    return Response.json({ error: '调度暂时不可用' }, { status: 503, headers });
  }
}
