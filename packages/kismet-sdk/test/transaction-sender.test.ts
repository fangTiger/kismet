import { describe, expect, it } from 'vitest';
import { isTransientTransactionRpcError } from '../src/server.js';

describe('交易 RPC 错误分类', () => {
  it.each([
    { cause: { code: -32601 } },
    { code: -32005 },
    { status: 429 },
    { cause: { code: 'ECONNRESET' } },
    new Error('TLS unexpected EOF'),
    new Error('The request timed out.'),
  ])('重试瞬时故障 %o', (error) => {
    expect(isTransientTransactionRpcError(error)).toBe(true);
  });

  it.each([
    { code: -32602, message: 'invalid params' },
    { code: -32000, message: 'insufficient funds for gas * price + value' },
    new Error('execution reverted'),
    null,
  ])('直接报告永久性故障 %o', (error) => {
    expect(isTransientTransactionRpcError(error)).toBe(false);
  });
});
