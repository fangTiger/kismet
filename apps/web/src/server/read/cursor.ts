import { z } from 'zod';
import { ApiError } from '../api/http';

export function encodeCursor(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

export function decodeCursor<T extends z.ZodType>(
  encoded: string,
  schema: T,
): z.output<T> {
  try {
    const decoded = Buffer.from(encoded, 'base64url');
    if (decoded.toString('base64url') === encoded) {
      const result = schema.safeParse(JSON.parse(decoded.toString('utf8')));
      if (result.success) return result.data;
    }
  } catch {
    // 无法解析的游标按普通输入错误处理。
  }
  throw new ApiError(400, 'INVALID_CURSOR', '分页游标无效');
}
