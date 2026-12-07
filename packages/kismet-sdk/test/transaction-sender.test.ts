import { describe, expect, it, vi } from 'vitest';
import {
  classifyRpcError,
  isTransientTransactionRpcError,
  redactMessage,
  retryRpcCall,
  RpcDeadlineExceeded,
} from '../src/server.js';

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

describe('共享 RPC 退避与日志', () => {
  it('辨别嵌套的范围错误与限流，保留原有瞬时错误分类', () => {
    expect(classifyRpcError({ cause: { code: -32012 } })).toBe('range');
    expect(
      classifyRpcError({
        code: -32005,
        details: 'maximum block range limit exceeded',
      }),
    ).toBe('range');
    expect(
      classifyRpcError({ code: -32005, message: 'request limit exceeded' }),
    ).toBe('rate-limit');
    expect(classifyRpcError({ status: 429 })).toBe('rate-limit');
    expect(classifyRpcError({ cause: { code: 'ECONNRESET' } })).toBe(
      'transient',
    );
  });

  it('在预算内多次退避并在耗尽时停止', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      const attempts: number[] = [];
      const work = retryRpcCall(
        async () => {
          attempts.push(Date.now());
          if (attempts.length < 6) throw { status: 429 };
          return 'ok';
        },
        { deadline: 25_000, maxRetries: 0 },
      );
      await vi.runAllTimersAsync();
      expect(await work).toBe('ok');
      expect(attempts).toEqual([0, 800, 2400, 5600, 12000, 18400]);

      const throttled = vi.fn(async () => {
        throw { code: -32005 };
      });
      const expired = expect(
        retryRpcCall(throttled, {
          deadline: Date.now() + 1000,
        }),
      ).rejects.toBeInstanceOf(RpcDeadlineExceeded);
      await vi.runAllTimersAsync();
      await expired;
      expect(throttled).toHaveBeenCalledTimes(2);
    } finally {
      random.mockRestore();
      vi.useRealTimers();
    }
  });

  it('脱敏 URL、数据库、私钥、原始交易、Cookie 与签名', () => {
    const message = redactMessage(
      [
        'https://user:url-secret@rpc.example/v2/path-secret?token=query-secret',
        'postgres://db-user:db-secret@db.example/kismet',
        '0x' + 'ab'.repeat(32),
        '0x' + 'cd'.repeat(64),
        '0x02' + 'ef'.repeat(100),
        'Cookie: __Host-session=cookie-secret; other=other-secret',
        '{"signature":"plain-signature","rawTransaction":"plain-transaction"}',
      ].join('\n'),
    );
    expect(message).not.toMatch(
      /secret|rpc\.example|db\.example|0x(?:ab|cd|02)|plain-/,
    );
    expect(message).toContain('[已脱敏]');
  });
});
