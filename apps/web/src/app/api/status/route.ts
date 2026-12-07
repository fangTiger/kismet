import { getDeploymentFromEnv } from 'kismet-sdk';
import { withDb } from '../../../server/db/client';
import { readScheduleStatus } from '../../../server/operations/schedule-status';

export const runtime = 'nodejs';

export async function GET() {
  const headers = { 'Cache-Control': 'no-store' };
  try {
    const { chainId } = getDeploymentFromEnv();
    return Response.json(
      await withDb((db) => readScheduleStatus(db, chainId)),
      { headers },
    );
  } catch {
    return Response.json(
      { error: '状态查询暂时不可用' },
      { status: 503, headers },
    );
  }
}
