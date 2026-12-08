import { adminEndpoints } from 'kismet-api';
import { logServerError } from 'kismet-sdk/server';
import type { Database } from '../db/client';
import { OperationError } from '../operations/errors';
import { createArcOperations } from '../operations/runtime';
import {
  adminError,
  adminJson,
  type AdminContext,
  type AdminReadOptions,
  type createAdminAuth,
} from './auth';
import { withAdmin } from './runtime';

type Operations = Pick<
  ReturnType<typeof createArcOperations>,
  | 'listQuestions'
  | 'listQuestionPage'
  | 'previewQuestions'
  | 'importQuestions'
  | 'actOnQuestions'
  | 'getQuestion'
  | 'saveQuestion'
  | 'deleteQuestion'
  | 'listResolutions'
  | 'getResolutionStatus'
  | 'previewResolution'
  | 'submitResolution'
  | 'exportFinalisations'
>;

async function readBody(request: Request) {
  return request.json().catch(() => undefined);
}

export function createAdminOperationHandlers(
  protect: ReturnType<typeof createAdminAuth>['protect'],
  loadOperations: (db: Database, deadline?: number) => Operations,
) {
  function execute(
    request: Request,
    work: (context: AdminContext) => Promise<Response>,
    options?: AdminReadOptions,
  ) {
    return protect(
      request,
      async (context) => {
        try {
          return await work(context);
        } catch (error) {
          if (error instanceof OperationError) {
            logServerError('admin-api', 'operations', error, {
              responseStatus: error.status,
              level: error.status >= 500 ? 'error' : 'warn',
            });
            return adminError(error.status, error.message);
          }
          throw error;
        }
      },
      options,
    );
  }

  return {
    listQuestions(request: Request) {
      return execute(
        request,
        async ({ db }) => {
          const search = new URL(request.url).searchParams;
          const operations = loadOperations(db);
          if (!search.size)
            return adminJson(adminEndpoints.questions.response, {
              items: await operations.listQuestions(),
            });
          const input = adminEndpoints.questions.query.safeParse(
            Object.fromEntries(search),
          );
          if (!input.success) return adminError(400, '题库查询参数无效');
          return adminJson(
            adminEndpoints.questions.response,
            await operations.listQuestionPage(input.data),
          );
        },
        { readOnly: true },
      );
    },

    previewQuestions(request: Request) {
      return execute(request, async ({ db }) => {
        const endpoint = adminEndpoints.previewQuestions;
        const input = endpoint.body.safeParse(await readBody(request));
        if (!input.success) return adminError(400, '每批题目数量须为 1–50');
        return adminJson(
          endpoint.response,
          await loadOperations(db, Date.now() + 25_000).previewQuestions(
            input.data,
          ),
        );
      });
    },

    importQuestions(request: Request) {
      return execute(request, async ({ db, actor }) => {
        const endpoint = adminEndpoints.importQuestions;
        const input = endpoint.body.safeParse(await readBody(request));
        if (!input.success) return adminError(400, '每批题目数量须为 1–50');
        return adminJson(
          endpoint.response,
          await loadOperations(db, Date.now() + 25_000).importQuestions(
            actor,
            input.data,
          ),
          201,
        );
      });
    },

    actOnQuestions(request: Request) {
      return execute(request, async ({ db, actor }) => {
        const endpoint = adminEndpoints.actOnQuestions;
        const input = endpoint.body.safeParse(await readBody(request));
        if (!input.success) return adminError(400, '题目批量操作参数无效');
        return adminJson(
          endpoint.response,
          await loadOperations(db, Date.now() + 25_000).actOnQuestions(
            actor,
            input.data,
          ),
        );
      });
    },

    getQuestion(request: Request, id: string) {
      return execute(
        request,
        async ({ db }) => {
          if (!adminEndpoints.question.params.safeParse({ id }).success)
            return adminError(400, '题库编号无效');
          const item = await loadOperations(db).getQuestion(id);
          return item
            ? adminJson(adminEndpoints.question.response, item)
            : adminError(404, '题目不存在');
        },
        { readOnly: true },
      );
    },

    saveQuestion(request: Request, id?: string) {
      return execute(request, async ({ db, actor }) => {
        if (
          id !== undefined &&
          !adminEndpoints.question.params.safeParse({ id }).success
        )
          return adminError(400, '题库编号无效');
        const endpoint =
          id === undefined
            ? adminEndpoints.createQuestion
            : adminEndpoints.updateQuestion;
        const input = endpoint.body.safeParse(await readBody(request));
        if (!input.success) return adminError(400, '题库参数无效');
        const item = await loadOperations(db).saveQuestion(
          actor,
          input.data,
          id,
        );
        return adminJson(endpoint.response, item, id === undefined ? 201 : 200);
      });
    },

    deleteQuestion(request: Request, id: string) {
      return execute(request, async ({ db, actor }) => {
        if (!adminEndpoints.question.params.safeParse({ id }).success)
          return adminError(400, '题库编号无效');
        await loadOperations(db).deleteQuestion(actor, id);
        return adminJson(adminEndpoints.deleteQuestion.response, {
          id,
          deleted: true,
        });
      });
    },

    listResolutions(request: Request) {
      return execute(request, async ({ db }) => {
        const items = await loadOperations(db).listResolutions();
        return adminJson(adminEndpoints.resolutions.response, { items });
      }, { readOnly: true });
    },

    resolutionStatus(request: Request) {
      return execute(request, async ({ db }) => {
        const query = adminEndpoints.resolutionStatus.query.safeParse(
          Object.fromEntries(new URL(request.url).searchParams),
        );
        if (!query.success) return adminError(400, '判定状态查询参数无效');
        const { questionId, fingerprint } = query.data;
        return adminJson(adminEndpoints.resolutionStatus.response,
          await loadOperations(db).getResolutionStatus(questionId, fingerprint));
      }, { readOnly: true });
    },

    previewResolution(request: Request) {
      return execute(request, async ({ db }) => {
        const input = adminEndpoints.previewResolution.body.safeParse(
          await readBody(request),
        );
        if (!input.success) return adminError(400, '判定参数无效');
        return adminJson(
          adminEndpoints.previewResolution.response,
          await loadOperations(db).previewResolution(input.data),
        );
      });
    },

    submitResolution(request: Request) {
      return execute(request, async ({ db, actor }) => {
        const parsed = adminEndpoints.submitResolution.body.safeParse(
          await readBody(request),
        );
        if (!parsed.success)
          return adminError(400, '判定提交需要参数及预览确认');
        const { input, confirmation } = parsed.data;
        return adminJson(
          adminEndpoints.submitResolution.response,
          await loadOperations(db).submitResolution(actor, input, confirmation),
        );
      });
    },

    exportFinalisations(request: Request) {
      return execute(request, async ({ db }) => {
        const previous = new URL(request.url).searchParams.get(
          'previousSafeTxHash',
        );
        const query = adminEndpoints.finalisations.query.safeParse({
          previousSafeTxHash: previous ?? undefined,
        });
        if (!query.success) return adminError(400, '上一个 Safe 交易哈希无效');
        return adminJson(
          adminEndpoints.finalisations.response,
          await loadOperations(db).exportFinalisations(
            query.data.previousSafeTxHash,
          ),
        );
      });
    },
  };
}

export const adminOperationHandlers = createAdminOperationHandlers(
  withAdmin,
  createArcOperations,
);
