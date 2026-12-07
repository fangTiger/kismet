import { z } from 'zod';
import { acknowledgeAlert, listAlerts } from '../monitoring/alerts';
import { adminError, adminJson, type createAdminAuth } from './auth';
import { withAdmin } from './runtime';

const limitSchema = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform(Number)
  .pipe(z.number().int().max(200));
const alertIdSchema = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform(Number)
  .pipe(z.number().int().max(2_147_483_647));
const alertQuerySchema = z.object({
  limit: limitSchema.optional(),
  includeAcknowledged: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
});

export function createAdminAlertHandlers(
  protect: ReturnType<typeof createAdminAuth>['protect'],
) {
  return {
    list(request: Request) {
      return protect(request, async ({ db }) => {
        const query = new URL(request.url).searchParams;
        const parsed = alertQuerySchema.safeParse({
          limit: query.get('limit') ?? undefined,
          includeAcknowledged: query.get('includeAcknowledged') ?? undefined,
        });
        if (!parsed.success) return adminError(400, '告警查询参数无效');
        return adminJson({ items: await listAlerts(db, parsed.data) });
      });
    },

    acknowledge(request: Request, rawId: string) {
      return protect(request, async ({ db, actor, chainId }) => {
        const id = alertIdSchema.safeParse(rawId);
        if (!id.success) return adminError(400, '告警编号无效');
        const exists = await acknowledgeAlert(db, {
          id: id.data,
          actor,
          chainId,
        });
        return exists
          ? adminJson({ id: id.data, acknowledged: true })
          : adminError(404, '告警不存在');
      });
    },
  };
}

export const adminAlertHandlers = createAdminAlertHandlers(withAdmin);
