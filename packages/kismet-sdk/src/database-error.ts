import { errorChain } from './rpc.js';

const transportCodes = new Set([
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETDOWN',
  'ENETUNREACH',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  'ETIMEDOUT',
  'ERR_STREAM_PREMATURE_CLOSE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
]);
const disconnect =
  /^(?:connection (?:terminated|closed|lost)|server closed the connection|socket (?:hang up|closed)|websocket(?: connection)? (?:was )?(?:closed|closing|is not open)|terminating connection due to administrator command|all attempts to open a websocket to connect to the database failed)/i;

export function databaseErrorDetails(error: unknown, database = false) {
  const chain = errorChain(error);
  const code =
    chain
      .map((entry) => entry.code)
      .find(
        (value): value is string =>
          typeof value === 'string' &&
          /^[A-Z0-9]{5}$/.test(value) &&
          !transportCodes.has(value),
      ) ?? null;
  const category = code
    ? code.startsWith('08') || /^57P0[123]$/.test(code)
      ? 'connection'
      : code.startsWith('40')
        ? 'serialization'
        : code.startsWith('23')
          ? 'constraint'
          : 'other'
    : chain.some(
          ({ code, message }) =>
            (typeof code === 'string' && transportCodes.has(code)) ||
            (typeof message === 'string' && disconnect.test(message)),
        )
      ? 'connection'
      : 'other';
  const wrapped = chain.some(
    ({ name, message }) =>
      name === 'DatabaseError' ||
      (typeof message === 'string' && message.startsWith('Failed query:')),
  );
  return code || database || wrapped
    ? ({ code, category } as const)
    : undefined;
}
