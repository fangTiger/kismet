type RpcErrorDetails = {
  readonly cause?: unknown;
  readonly code?: unknown;
  readonly status?: unknown;
  readonly message?: unknown;
  readonly shortMessage?: unknown;
  readonly details?: unknown;
  readonly name?: unknown;
};

export function errorChain(error: unknown): RpcErrorDetails[] {
  const seen = new Set<unknown>();
  const chain: RpcErrorDetails[] = [];
  while (typeof error === 'object' && error !== null && !seen.has(error)) {
    seen.add(error);
    const entry = error as RpcErrorDetails;
    chain.push(entry);
    error = entry.cause;
  }
  return chain;
}

export function errorText(entry: RpcErrorDetails): string {
  return [entry.shortMessage, entry.details, entry.message]
    .filter((part): part is string => typeof part === 'string')
    .map((part) => part.split(/\r?\n/, 1)[0])
    .join('\n');
}

const transientCodes = new Set<unknown>([
  -32601,
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EPIPE',
  'ETIMEDOUT',
  'ERR_SSL_UNEXPECTED_EOF_WHILE_READING',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
]);
const rangePattern =
  /\b(?:range (?:is )?too (?:large|wide)|(?:block|query|requested|log) range[^\n]{0,80}(?:exceed|limit|maximum|max\b|at most|too (?:large|wide))|(?:exceed|limit|maximum|max\b)[^\n]{0,80}(?:block (?:range|span)|\d+ blocks)|query returned more than|too many (?:logs|results)|(?:log|response|result) (?:size|count) (?:limit|exceed))/i;
const ratePattern =
  /\b(?:too many requests|rate[ -]?limit(?:ed|ing)?|request rate exceeded)\b/i;
const transientPattern =
  /(?:timed out|timeout|unexpected eof|tls[^\n]*eof|socket hang up|socket has been closed|connection (?:closed|reset|aborted|interrupted|terminated)|fetch failed)/i;

export function numericErrorField(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
  if (typeof value === 'string' && /^-?\d{1,6}$/.test(value))
    return Number(value);
}

export function classifyRpcError(error: unknown) {
  const chain = errorChain(error);
  const message =
    typeof error === 'string' ? error : chain.map(errorText).join('\n');
  if (
    chain.some(({ code }) => numericErrorField(code) === -32012) ||
    rangePattern.test(message)
  )
    return 'range';
  if (
    chain.some(
      ({ code, status, name }) =>
        numericErrorField(code) === -32005 ||
        numericErrorField(code) === 429 ||
        numericErrorField(status) === 429 ||
        name === 'LimitExceededRpcError',
    ) ||
    ratePattern.test(message)
  )
    return 'rate-limit';
  if (
    chain.some(
      ({ code, status, name }) =>
        transientCodes.has(code) ||
        (typeof status === 'number' && status >= 500 && status <= 599) ||
        name === 'TimeoutError' ||
        name === 'AbortError' ||
        name === 'SocketClosedError',
    ) ||
    transientPattern.test(message)
  )
    return 'transient';
  return 'permanent';
}

export class RpcDeadlineExceeded extends Error {
  constructor(cause?: unknown) {
    super('RPC 调用时间预算已耗尽', { cause });
    this.name = 'RpcDeadlineExceeded';
  }
}

export const DEFAULT_RPC_RETRY_BUDGET_MS = 30_000;
export const DEFAULT_RPC_TIMEOUT_MS = 8_000;

export function rpcTimeoutMs(value = process.env.ARC_RPC_TIMEOUT_MS) {
  const timeout = Number(value ?? DEFAULT_RPC_TIMEOUT_MS);
  if (!Number.isSafeInteger(timeout) || timeout <= 0 || timeout > 2_147_483_647)
    throw new RangeError(
      'ARC_RPC_TIMEOUT_MS 必须为正整数毫秒且不超过计时器上限',
    );
  return timeout;
}

export async function withinRpcDeadline<T>(
  deadline: number,
  call: () => Promise<T>,
  lastError?: unknown,
): Promise<T> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new RpcDeadlineExceeded(lastError);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      call(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new RpcDeadlineExceeded(lastError)),
          Math.min(remaining, 2_147_483_647),
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** 限流和普通瞬时错误各自计数，共用同一个绝对截止时间。 */
export async function retryRpcCall<T>(
  call: () => Promise<T>,
  {
    deadline = Date.now() + DEFAULT_RPC_RETRY_BUDGET_MS,
    maxRetries = 2,
    retryDelayMs = 250,
  }: { deadline?: number; maxRetries?: number; retryDelayMs?: number } = {},
): Promise<T> {
  let lastError: unknown;
  let rateRetries = 0;
  let transientRetries = 0;
  for (;;) {
    try {
      return await withinRpcDeadline(deadline, call, lastError);
    } catch (error) {
      lastError = error;
      if (error instanceof RpcDeadlineExceeded) throw error;
      const kind = classifyRpcError(error);
      let waitMs: number;
      if (kind === 'rate-limit') {
        const base = 1_000 * 2 ** Math.min(rateRetries++, 3);
        waitMs = Math.round(base * (0.8 + Math.random() * 0.2));
      } else if (kind === 'transient' && transientRetries < maxRetries) {
        waitMs = Math.min(
          2_147_483_647,
          retryDelayMs * 2 ** Math.min(transientRetries++, 31),
        );
      } else {
        throw error;
      }

      const remaining = deadline - Date.now();
      if (waitMs >= remaining) throw new RpcDeadlineExceeded(error);
      if (waitMs > 0)
        await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
    }
  }
}
