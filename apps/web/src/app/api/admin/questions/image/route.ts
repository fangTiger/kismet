import { adminEndpoints } from 'kismet-api';
import { adminError, adminJson } from '../../../../../server/admin/auth';
import { uploadQuestionImage } from '../../../../../server/admin/question-image';
import { withAdmin } from '../../../../../server/admin/runtime';
import { auditLog } from '../../../../../server/db/schema';
import { OperationError } from '../../../../../server/operations/errors';

export const runtime = 'nodejs';
export const maxDuration = 30;

export function GET(request: Request) {
  return withAdmin(
    request,
    async () =>
      adminJson(adminEndpoints.questionImageConfig.response, {
        enabled: Boolean(process.env.BLOB_READ_WRITE_TOKEN?.trim()),
      }),
    { readOnly: true },
  );
}

export function POST(request: Request) {
  return withAdmin(request, async ({ actor, db, chainId }) => {
    const token = process.env.BLOB_READ_WRITE_TOKEN?.trim();
    if (!token) return adminError(503, '未配置图片上传服务');
    try {
      const result = await uploadQuestionImage(request, token);
      await db
        .insert(auditLog)
        .values({
          chainId,
          actor,
          action: 'question.image.upload',
          params: result,
        });
      return adminJson(
        adminEndpoints.uploadQuestionImage.response,
        { url: result.url },
        201,
      );
    } catch (error) {
      if (error instanceof OperationError)
        return adminError(error.status, error.message);
      throw error;
    }
  });
}
