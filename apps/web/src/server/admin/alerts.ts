import { adminEndpoints } from 'kismet-api';
import { acknowledgeAlert, listAlerts } from '../monitoring/alerts';
import { adminError, adminJson, type createAdminAuth } from './auth';
import { withAdmin } from './runtime';

export function createAdminAlertHandlers(
  protect: ReturnType<typeof createAdminAuth>['protect'],
) {
  return {
    list(request: Request) {
      return protect(
        request,
        async ({ db }) => {
          const query = new URL(request.url).searchParams;
          const parsed = adminEndpoints.alerts.query.safeParse({
            limit: query.get('limit') ?? undefined,
            includeAcknowledged: query.get('includeAcknowledged') ?? undefined,
          });
          if (!parsed.success) return adminError(400, '告警查询参数无效');
          return adminJson(adminEndpoints.alerts.response, {
            items: await listAlerts(db, parsed.data),
          });
        },
        { readOnly: true },
      );
    },

    acknowledge(request: Request, rawId: string) {
      return protect(request, async ({ db, actor, chainId }) => {
        const params = adminEndpoints.acknowledgeAlert.params.safeParse({
          id: rawId,
        });
        if (!params.success) return adminError(400, '告警编号无效');
        const exists = await acknowledgeAlert(db, {
          id: params.data.id,
          actor,
          chainId,
        });
        return exists
          ? adminJson(adminEndpoints.acknowledgeAlert.response, {
              id: params.data.id,
              acknowledged: true,
            })
          : adminError(404, '告警不存在');
      });
    },
  };
}

export const adminAlertHandlers = createAdminAlertHandlers(withAdmin);
