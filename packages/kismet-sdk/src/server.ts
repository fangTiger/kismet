import { setTimeout as delay } from 'node:timers/promises';
import {
  createPublicClient,
  http,
  isAddressEqual,
  keccak256,
  parseGwei,
  parseTransaction,
  TransactionReceiptNotFoundError,
  type Address,
  type Hash,
  type Hex,
  type TransactionReceipt,
  type TransactionSerializableEIP1559,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

export interface TransactionFees {
  readonly maxFeePerGas: bigint;
  readonly maxPriorityFeePerGas: bigint;
}

export interface TransactionAttempt extends TransactionFees {
  readonly hash: Hash;
  readonly rawTransaction: Hex;
  readonly signedAt: number;
  readonly broadcastAt?: number;
  readonly replaces?: Hash;
  readonly status:
    'signed' | 'broadcast' | 'replaced' | 'confirmed' | 'reverted';
}

export interface PendingTransaction {
  readonly businessKey: string;
  readonly from: Address;
  readonly nonce: number;
  readonly chainId: number;
  readonly status: 'pending' | 'confirmed' | 'reverted';
  readonly attempts: readonly TransactionAttempt[];
  readonly receipt?: TransactionReceipt;
}

/**
 * 每个网络独立存储，业务键与（发送地址、nonce）分别唯一。
 * insert 必须原子地插入记录并拒绝冲突，update 必须原子地保存尝试链和回执。
 */
export interface TransactionSenderStore {
  findByBusinessKey(
    businessKey: string,
  ): Promise<PendingTransaction | undefined>;
  findByNonce(
    from: Address,
    nonce: number,
  ): Promise<PendingTransaction | undefined>;
  insert(record: PendingTransaction): Promise<void>;
  update(record: PendingTransaction): Promise<void>;
}

export interface TransactionSenderLock {
  /** 跨调用方串行，锁必须覆盖回调直至其异步操作完成。 */
  withLock<T>(from: Address, task: () => Promise<T>): Promise<T>;
}

export interface TransactionSenderRequest {
  readonly to?: Address | null;
  readonly data?: Hex;
  readonly value?: bigint;
  readonly gas?: bigint;
}

export interface TransactionSenderOptions {
  readonly privateKey: Hex;
  readonly chainId: number;
  readonly rpcUrl: string;
  readonly store: TransactionSenderStore;
  readonly lock: TransactionSenderLock;
  readonly maxPriorityFeePerGas?: bigint;
  readonly maxFeeFloorPerGas?: bigint;
  readonly baseFeeMultiplier?: bigint;
  readonly maxRetries?: number;
  readonly retryDelayMs?: number;
  readonly rpcTimeoutMs?: number;
  readonly replacementAfterMs?: number;
}

export interface TransactionSender {
  readonly address: Address;
  send(
    businessKey: string,
    request: TransactionSenderRequest,
  ): Promise<PendingTransaction>;
  resume(businessKey: string): Promise<PendingTransaction | undefined>;
}

type RpcFailure =
  | 'transient'
  | 'fee-too-low'
  | 'already-known'
  | 'receipt-not-found'
  | 'rejected';

const rpcFailureMessages: Record<RpcFailure, string> = {
  transient: '瞬时故障重试次数已耗尽',
  'fee-too-low': '交易手续费不足',
  'already-known': '原始交易已存在',
  'receipt-not-found': '未查到交易回执',
  rejected: 'RPC 请求被拒绝',
};

export class TransactionRpcError extends Error {
  constructor(
    readonly phase: 'read' | 'broadcast',
    readonly kind: RpcFailure,
    readonly transactionHash?: Hash,
  ) {
    const operation =
      phase === 'broadcast' ? '原始交易广播失败' : '交易 RPC 读请求失败';
    super(`${operation}（${rpcFailureMessages[kind]}）`);
    this.name = 'TransactionRpcError';
  }
}

type RpcErrorDetails = {
  readonly cause?: unknown;
  readonly code?: unknown;
  readonly status?: unknown;
  readonly message?: unknown;
  readonly details?: unknown;
  readonly name?: unknown;
};

function errorChain(error: unknown): RpcErrorDetails[] {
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

function errorText(entry: RpcErrorDetails): string {
  return [entry.message, entry.details]
    .filter((part) => typeof part === 'string')
    .join('\n');
}

const transientCodes = new Set<unknown>([
  -32601,
  -32005,
  429,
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

export function isTransientTransactionRpcError(error: unknown): boolean {
  return errorChain(error).some(
    (entry) =>
      (entry instanceof TransactionRpcError && entry.kind === 'transient') ||
      transientCodes.has(entry.code) ||
      entry.status === 429 ||
      entry.name === 'TimeoutError' ||
      entry.name === 'AbortError' ||
      entry.name === 'SocketClosedError' ||
      /(?:too many requests|rate limit|timed out|timeout|unexpected eof|tls[^\n]*eof|socket hang up|socket has been closed|connection (?:closed|reset|aborted|interrupted|terminated)|fetch failed)/i.test(
        errorText(entry),
      ),
  );
}

function classifyRpcFailure(error: unknown): RpcFailure {
  if (error instanceof TransactionReceiptNotFoundError)
    return 'receipt-not-found';
  if (isTransientTransactionRpcError(error)) return 'transient';
  const text = errorChain(error).map(errorText).join('\n');
  if (/\b(?:already known|already imported|known transaction)\b/i.test(text))
    return 'already-known';
  if (
    /\b(?:transaction underpriced|(?:fee cap|max ?fee ?per ?gas) (?:is )?(?:below|less than) (?:the )?(?:block )?base ?fee)\b/i.test(
      text,
    )
  ) {
    return 'fee-too-low';
  }
  return 'rejected';
}

function max(a: bigint, b: bigint): bigint {
  return a >= b ? a : b;
}

function bumpFee(value: bigint): bigint {
  return value + max(1n, (value + 7n) / 8n);
}

function currentAttempt(record: PendingTransaction): TransactionAttempt {
  const attempt = record.attempts.at(-1);
  if (!attempt) throw new Error('交易记录缺少已签名的尝试');
  return attempt;
}

export class TransactionNonceReservedError extends Error {
  constructor(
    readonly businessKey: string,
    readonly from: Address,
    readonly nonce: number,
  ) {
    super(`发送地址 ${from} 的 nonce ${nonce} 已被持久化交易占用`);
    this.name = 'TransactionNonceReservedError';
  }
}

/** 在服务端创建签名器。send 按业务键幂等，resume 负责待确认交易的恢复与提价。 */
export function createTransactionSender(
  options: TransactionSenderOptions,
): TransactionSender {
  const {
    privateKey,
    rpcUrl,
    chainId,
    store,
    lock,
    maxPriorityFeePerGas = parseGwei('1'),
    maxFeeFloorPerGas = parseGwei('40'),
    baseFeeMultiplier = 2n,
    maxRetries = 3,
    retryDelayMs = 250,
    rpcTimeoutMs = 10_000,
    replacementAfterMs = 120_000,
  } = options;

  for (const value of [
    chainId,
    maxRetries,
    retryDelayMs,
    rpcTimeoutMs,
    replacementAfterMs,
  ]) {
    if (!Number.isSafeInteger(value) || value < 0)
      throw new RangeError('交易发送器的数字配置必须为非负安全整数');
  }
  if (chainId === 0 || rpcTimeoutMs === 0 || rpcTimeoutMs > 2_147_483_647) {
    throw new RangeError('链 ID 或 RPC 超时时间超出范围');
  }
  if (
    maxPriorityFeePerGas < 0n ||
    maxFeeFloorPerGas < 0n ||
    baseFeeMultiplier < 1n
  ) {
    throw new RangeError('交易发送器的费率配置超出范围');
  }

  const account = (() => {
    try {
      if (!/^0x[0-9a-f]{64}$/i.test(privateKey)) throw new Error();
      return privateKeyToAccount(privateKey);
    } catch {
      throw new Error('本地交易签名私钥无效');
    }
  })();
  const from = account.address;
  const rpc = createPublicClient({
    transport: http(rpcUrl, { retryCount: 0, timeout: rpcTimeoutMs }),
  });

  async function retryRpc<T>(
    call: () => Promise<T>,
    transactionHash?: Hash,
  ): Promise<T> {
    let waitMs = Math.min(retryDelayMs, 2_147_483_647);
    for (let retry = 0; ; retry++) {
      try {
        return await call();
      } catch (error) {
        const kind = classifyRpcFailure(error);
        if (retry >= maxRetries || kind !== 'transient') {
          // viem 的原始错误可能含 RPC 凭据或已签名的请求体。
          throw new TransactionRpcError(
            transactionHash ? 'broadcast' : 'read',
            kind,
            transactionHash,
          );
        }
        if (waitMs > 0) await delay(waitMs);
        waitMs = Math.min(waitMs * 2, 2_147_483_647);
      }
    }
  }

  async function assertRpcChain(): Promise<void> {
    const connectedChainId = await retryRpc(() => rpc.getChainId());
    if (chainId !== connectedChainId)
      throw new Error('交易发送器配置的链 ID 与 RPC 不一致');
  }

  async function getFees(previous?: TransactionFees): Promise<TransactionFees> {
    const { baseFeePerGas } = await retryRpc(() =>
      rpc.getBlock({ blockTag: 'latest' }),
    );
    if (baseFeePerGas == null)
      throw new Error('最新区块缺少 EIP-1559 基础费用');
    const priority = previous
      ? max(maxPriorityFeePerGas, bumpFee(previous.maxPriorityFeePerGas))
      : maxPriorityFeePerGas;
    let feeCap = max(maxFeeFloorPerGas, baseFeeMultiplier * baseFeePerGas);
    if (previous) feeCap = max(feeCap, bumpFee(previous.maxFeePerGas));
    return {
      maxPriorityFeePerGas: priority,
      maxFeePerGas: max(feeCap, priority),
    };
  }

  async function sign(
    request: Omit<TransactionSerializableEIP1559, 'chainId' | 'type'>,
    fees: TransactionFees,
    replaces?: Hash,
  ): Promise<TransactionAttempt> {
    const rawTransaction = await account.signTransaction({
      ...request,
      ...fees,
      type: 'eip1559',
      chainId,
    });
    return {
      ...fees,
      rawTransaction,
      hash: keccak256(rawTransaction),
      signedAt: Date.now(),
      replaces,
      status: 'signed',
    };
  }

  async function reconcile(
    record: PendingTransaction,
  ): Promise<PendingTransaction> {
    for (const { hash } of record.attempts) {
      let receipt: TransactionReceipt;
      try {
        receipt = await retryRpc(() => rpc.getTransactionReceipt({ hash }));
      } catch (error) {
        if (
          error instanceof TransactionRpcError &&
          error.kind === 'receipt-not-found'
        )
          continue;
        throw error;
      }
      if (receipt.transactionHash !== hash)
        throw new Error('RPC 返回的交易回执哈希不一致');
      const status = receipt.status === 'success' ? 'confirmed' : 'reverted';
      const resolved: PendingTransaction = {
        ...record,
        status,
        receipt,
        attempts: record.attempts.map((attempt) => ({
          ...attempt,
          status: attempt.hash === hash ? status : 'replaced',
        })),
      };
      await store.update(resolved);
      return resolved;
    }
    return record;
  }

  async function broadcast(
    record: PendingTransaction,
  ): Promise<PendingTransaction> {
    const active = currentAttempt(record);
    try {
      const hash = await retryRpc(
        () =>
          rpc.sendRawTransaction({
            serializedTransaction: active.rawTransaction,
          }),
        active.hash,
      );
      if (hash !== active.hash)
        throw new Error('RPC 返回的广播交易哈希与本地签名不一致');
    } catch (error) {
      if (
        !(error instanceof TransactionRpcError) ||
        error.kind !== 'already-known'
      ) {
        // 广播响应丢失或同 nonce 的旧交易抢先上链时，回执仍可能已经存在。
        const resolved = await reconcile(record);
        if (resolved.status !== 'pending') return resolved;
        throw error;
      }
    }
    if (active.broadcastAt !== undefined) return reconcile(record);
    const sent: PendingTransaction = {
      ...record,
      attempts: [
        ...record.attempts.slice(0, -1),
        {
          ...active,
          broadcastAt: Date.now(),
          status: 'broadcast',
        },
      ],
    };
    await store.update(sent);
    return reconcile(sent);
  }

  return {
    address: from,

    async send(
      businessKey: string,
      request: TransactionSenderRequest,
    ): Promise<PendingTransaction> {
      return lock.withLock(from, async () => {
        const existing = await store.findByBusinessKey(businessKey);
        if (existing) {
          if (existing.chainId !== chainId)
            throw new Error('业务键关联的交易链 ID 不匹配');
          return existing;
        }
        await assertRpcChain();
        const nonce = await retryRpc(() =>
          rpc.getTransactionCount({ address: from, blockTag: 'pending' }),
        );
        const reserved = await store.findByNonce(from, nonce);
        if (reserved)
          throw new TransactionNonceReservedError(
            reserved.businessKey,
            reserved.from,
            reserved.nonce,
          );
        const { to, data, value } = request;
        const fees = await getFees();
        const gas =
          request.gas ??
          (await retryRpc(() =>
            rpc.estimateGas({ account: from, to, data, value, ...fees }),
          ));
        const attempt = await sign({ to, data, value, nonce, gas }, fees);
        const record: PendingTransaction = {
          businessKey,
          from,
          nonce,
          chainId,
          status: 'pending',
          attempts: [attempt],
        };
        await store.insert(record);
        return broadcast(record);
      });
    },

    async resume(businessKey: string): Promise<PendingTransaction | undefined> {
      return lock.withLock(from, async () => {
        const record = await store.findByBusinessKey(businessKey);
        if (!record) return undefined;
        if (record.chainId !== chainId)
          throw new Error('业务键关联的交易链 ID 不匹配');
        if (record.status !== 'pending') return record;
        if (!isAddressEqual(record.from, from))
          throw new Error('待确认交易的发送地址不匹配');
        await assertRpcChain();
        const resolved = await reconcile(record);
        if (resolved.status !== 'pending') return resolved;

        const active = currentAttempt(record);
        const pastDeadline =
          Date.now() - (active.broadcastAt ?? active.signedAt) >=
          replacementAfterMs;
        if (active.broadcastAt === undefined || !pastDeadline) {
          try {
            return await broadcast(record);
          } catch (error) {
            // 先重发存储中的原始字节。广播始终未获认可时，超时后仍可提价。
            const canReplace =
              error instanceof TransactionRpcError &&
              error.phase === 'broadcast' &&
              (error.kind === 'transient' || error.kind === 'fee-too-low');
            if (!pastDeadline || !canReplace) throw error;
          }
        }
        const transaction = parseTransaction(active.rawTransaction);
        if (
          transaction.type !== 'eip1559' ||
          transaction.chainId !== chainId ||
          transaction.nonce !== record.nonce
        ) {
          throw new Error('用于提价的原始交易与存储记录不匹配');
        }
        const { to, data, value, gas, accessList } = transaction;
        const fees = await getFees(active);
        const attempt = await sign(
          { to, data, value, gas, accessList, nonce: record.nonce },
          fees,
          active.hash,
        );
        const replacement = {
          ...record,
          attempts: [...record.attempts, attempt],
        };
        await store.update(replacement);
        return broadcast(replacement);
      });
    },
  };
}
