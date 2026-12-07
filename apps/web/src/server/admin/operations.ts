import { isHash, type Hash } from 'viem';
import { z } from 'zod';
import type { Database } from '../db/client';
import { OperationError } from '../operations/errors';
import {
  resolutionConfirmationSchema,
  resolutionInputSchema,
} from '../operations/markets';
import { questionInputSchema } from '../operations/questions';
import { createArcOperations } from '../operations/runtime';
import {
  adminError,
  adminJson,
  type AdminContext,
  type createAdminAuth,
} from './auth';
import { withAdmin } from './runtime';

const submitResolutionSchema = z.object({
  input: resolutionInputSchema,
  confirmation: resolutionConfirmationSchema,
});
const questionIdSchema = z.uuid();
const safeHashSchema = z
  .custom<Hash>((value) => typeof value === 'string' && isHash(value))
  .optional();

type Operations = Pick<
  ReturnType<typeof createArcOperations>,
  | 'listQuestions'
  | 'getQuestion'
  | 'saveQuestion'
  | 'deleteQuestion'
  | 'previewResolution'
  | 'submitResolution'
  | 'exportFinalisations'
>;

async function readBody(request: Request) {
  return request.json().catch(() => undefined);
}

export function createAdminOperationHandlers(
  protect: ReturnType<typeof createAdminAuth>['protect'],
  loadOperations: (db: Database) => Operations,
) {
  function execute(
    request: Request,
    work: (context: AdminContext) => Promise<Response>,
  ) {
    return protect(request, async (context) => {
      try {
        return await work(context);
      } catch (error) {
        if (error instanceof OperationError)
          return adminError(error.status, error.message);
        throw error;
      }
    });
  }

  return {
    listQuestions(request: Request) {
      return execute(request, async ({ db }) =>
        adminJson({ items: await loadOperations(db).listQuestions() }),
      );
    },

    getQuestion(request: Request, id: string) {
      return execute(request, async ({ db }) => {
        if (!questionIdSchema.safeParse(id).success)
          return adminError(400, '题库编号无效');
        const item = await loadOperations(db).getQuestion(id);
        return item ? adminJson(item) : adminError(404, '题目不存在');
      });
    },

    saveQuestion(request: Request, id?: string) {
      return execute(request, async ({ db, actor }) => {
        if (id !== undefined && !questionIdSchema.safeParse(id).success)
          return adminError(400, '题库编号无效');
        const input = questionInputSchema.safeParse(await readBody(request));
        if (!input.success) return adminError(400, '题库参数无效');
        const item = await loadOperations(db).saveQuestion(
          actor,
          input.data,
          id,
        );
        return adminJson(item, id === undefined ? 201 : 200);
      });
    },

    deleteQuestion(request: Request, id: string) {
      return execute(request, async ({ db, actor }) => {
        if (!questionIdSchema.safeParse(id).success)
          return adminError(400, '题库编号无效');
        await loadOperations(db).deleteQuestion(actor, id);
        return adminJson({ id, deleted: true });
      });
    },

    previewResolution(request: Request) {
      return execute(request, async ({ db }) => {
        const input = resolutionInputSchema.safeParse(await readBody(request));
        if (!input.success) return adminError(400, '判定参数无效');
        return adminJson(
          await loadOperations(db).previewResolution(input.data),
        );
      });
    },

    submitResolution(request: Request) {
      return execute(request, async ({ db, actor }) => {
        const parsed = submitResolutionSchema.safeParse(
          await readBody(request),
        );
        if (!parsed.success)
          return adminError(400, '判定提交需要参数及预览确认');
        const { input, confirmation } = parsed.data;
        return adminJson(
          await loadOperations(db).submitResolution(actor, input, confirmation),
        );
      });
    },

    exportFinalisations(request: Request) {
      return execute(request, async ({ db }) => {
        const previous = new URL(request.url).searchParams.get(
          'previousSafeTxHash',
        );
        const hash = safeHashSchema.safeParse(previous ?? undefined);
        if (!hash.success) return adminError(400, '上一个 Safe 交易哈希无效');
        return adminJson(
          await loadOperations(db).exportFinalisations(hash.data),
        );
      });
    },
  };
}

export const adminOperationHandlers = createAdminOperationHandlers(
  withAdmin,
  createArcOperations,
);
