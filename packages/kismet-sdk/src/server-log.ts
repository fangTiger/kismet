import {
  classifyRpcError,
  errorChain,
  errorText,
  numericErrorField,
} from './rpc.js';

import { databaseErrorDetails } from './database-error.js';

const redacted = '[已脱敏]';

export function redactMessage(message: string): string {
  return message
    .replace(/\b(?:https?|wss?|postgres(?:ql)?):\/\/[^\s<>"'`]+/gi, redacted)
    .replace(/\b0x[0-9a-f]{64,}/gi, redacted)
    .replace(/\b(?:set-cookie|cookie|authorization)\s*:[^\r\n]*/gi, redacted)
    .replace(
      /(?:"(?:cookie|set-cookie|authorization|signature|private[_-]?key|raw[_-]?transaction|serialized[_-]?transaction)"\s*:\s*"(?:[^"\\]|\\.)*"|\b(?:signature|private[_-]?key|raw[_-]?transaction|serialized[_-]?transaction|api[_-]?key|token|password)\s*[:=]\s*[^\s,;}]+)/gi,
      redacted,
    );
}

const rpcMessages = {
  range: 'RPC 日志区块跨度或结果范围过大',
  'rate-limit': 'RPC 请求触发限流',
  transient: 'RPC 连接暂时不可用或超时',
} as const;

function diagnostic(error: unknown) {
  const text = redactMessage(errorChain(error).map(errorText).join('\n'));
  const kind = classifyRpcError(error);
  if (kind !== 'permanent') return rpcMessages[kind];
  if (errorChain(error).some(({ name }) => name === 'RpcDeadlineExceeded'))
    return 'RPC 调用时间预算已耗尽';
  if (/\bexecution reverted\b/i.test(text)) return '链上调用执行回滚';
  if (/\b(?:invalid params|invalid argument)\b/i.test(text))
    return '请求参数无效';
  if (/\b(?:already known|known transaction|already imported)\b/i.test(text))
    return '原始交易已存在';
  if (/\bnonce too low\b/i.test(text)) return '交易 nonce 已被链上消耗';
  if (/\b(?:underpriced|base fee)\b/i.test(text)) return '交易手续费不足';
  if (/\b(?:failed query|database|postgres)\b/i.test(text))
    return '数据库操作失败';
  return '服务操作失败';
}

export function logServerError(
  scope: string,
  operation: string,
  error: unknown,
  options: {
    responseStatus?: number;
    level?: 'warn' | 'error';
    database?: boolean;
  } = {},
) {
  // 底层错误可能附带整份请求或 SQL 参数，日志只提取状态与固定诊断消息。
  const chain = errorChain(error);
  const rpcCode =
    chain
      .map(({ code }) => numericErrorField(code))
      .find((code) => code !== undefined && code < 0) ?? null;
  const status = chain
    .map(
      ({ status, code }) =>
        numericErrorField(status) ??
        (numericErrorField(code) === 429 ? 429 : undefined),
    )
    .find((value) => value !== undefined && value >= 100 && value <= 599);
  const { responseStatus, level = 'error' } = options;
  const database = databaseErrorDetails(error, options.database);
  const name = chain[0]?.name;
  const errorName =
    typeof name === 'string' &&
    /^(?:[A-Z][a-zA-Z0-9]{0,48}(?:Error|Exception)|Error|RpcDeadlineExceeded)$/.test(
      name,
    )
      ? name
      : 'Error';
  console[level](
    JSON.stringify({
      scope,
      operation,
      errorName,
      rpcCode,
      httpStatus: status ?? responseStatus ?? null,
      ...(responseStatus !== undefined &&
      status !== undefined &&
      status !== responseStatus
        ? { responseStatus }
        : {}),
      ...database,
      message: database ? '数据库操作失败' : diagnostic(error),
    }),
  );
}
