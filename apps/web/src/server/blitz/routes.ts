import { blitzEndpoints } from 'kismet-api';
import { getBlitzDeploymentFromEnv, type BlitzDeployment } from 'kismet-sdk';
import { logServerError } from 'kismet-sdk/server';
import { ApiError, apiErrorResponse, contractJson } from '../api/http';
import { requestIp } from '../api/memory';
import { createArcServerClient } from '../arc-rpc';
import { withDb, type Database } from '../db/client';
import { takeRateLimit } from '../db/rate-limit';
import { createAlertSink } from '../monitoring/alerts';
import { canWriteOperations } from '../operations/runtime';
import { readBlitzRaw } from './archive';
import { createSignerAuthorization } from './chain';
import {
  createSnapshotService,
  isBlitzMinute,
  readBlitzSigner,
} from './snapshots';

function loadService(db: Database, deployment: BlitzDeployment) {
  const deadline = Date.now() + 25_000;
  let account: ReturnType<typeof readBlitzSigner>;
  if (canWriteOperations()) {
    try {
      account = readBlitzSigner();
    } catch (error) {
      logServerError('blitz', 'configure-signer', error);
    }
  }
  return createSnapshotService({
    db,
    deployment,
    account,
    deadline,
    authorize:
      account &&
      createSignerAuthorization(
        createArcServerClient({ deadline }),
        deployment,
      ),
    report: account && createAlertSink(db),
  });
}

const invalid = () => new ApiError(400, 'invalid_parameters', '请求参数无效');
const unavailable = () =>
  new ApiError(503, 'unavailable', 'Blitz 签名服务暂时不可用');

export function createBlitzHandlers({
  useDb = withDb,
  deployment = getBlitzDeploymentFromEnv,
  service = loadService,
  limit = 60,
  now = () => new Date(),
}: {
  useDb?: typeof withDb;
  deployment?: () => BlitzDeployment | undefined;
  service?: typeof loadService;
  limit?: number;
  now?: () => Date;
} = {}) {
  async function rateLimit(db: Database, request: Request, scope: string) {
    if (!(await takeRateLimit(db, scope, requestIp(request), now(), limit)))
      throw new ApiError(429, 'rate_limited', '请求过于频繁');
  }

  return {
    async snapshot(request: Request, params: { t: string }) {
      const endpoint = blitzEndpoints.snapshot;
      try {
        const parsed = endpoint.params.safeParse(params);
        if (!parsed.success || !isBlitzMinute(Number(parsed.data.t)))
          throw invalid();
        return await useDb(async (db) => {
          await rateLimit(db, request, 'blitz-snapshot');
          const configured = deployment();
          if (!configured) throw unavailable();
          const result = await service(db, configured).getOrCreateSnapshot(
            Number(parsed.data.t),
          );
          if (result.status === 'ready')
            return contractJson(endpoint.response, result.bundle);
          if (result.status === 'pending')
            return contractJson(
              endpoint.responseByStatus[202],
              { status: 'pending' },
              202,
              { 'Retry-After': String(result.retryAfter) },
            );
          throw result.status === 'invalid' ? invalid() : unavailable();
        });
      } catch (error) {
        return apiErrorResponse(error, 'blitz-api', endpoint.path);
      }
    },

    async evidence(request: Request, params: { rawKeccak: string }) {
      const endpoint = blitzEndpoints.evidence;
      try {
        const parsed = endpoint.params.safeParse(params);
        if (!parsed.success) throw invalid();
        return await useDb(async (db) => {
          await rateLimit(db, request, 'blitz-evidence');
          const raw = await readBlitzRaw(db, parsed.data.rawKeccak);
          if (!raw)
            throw new ApiError(404, 'not_found', '未找到 Blitz 原始响应');
          return new Response(Uint8Array.from(raw), {
            headers: {
              'Content-Type': 'text/plain',
              'X-Content-Type-Options': 'nosniff',
              'Cache-Control': 'no-store',
            },
          });
        });
      } catch (error) {
        return apiErrorResponse(error, 'blitz-api', endpoint.path);
      }
    },
  };
}
