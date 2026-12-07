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
  readonly status: 'pending' | 'confirmed' | 'reverted' | 'superseded_external';
  readonly attempts: readonly TransactionAttempt[];
  readonly receipt?: TransactionReceipt;
  readonly externalNonceObservedAt?: number;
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

export interface TransactionSendOptions {
  /** 用单独的时间预算等候回执时，广播获接受即返回。 */
  readonly deferReceipt?: boolean;
}

export interface TransactionSenderOptions {
  readonly privateKey: Hex;
  readonly chainId: number;
  readonly rpcUrl: string;
  readonly fallbackRpcUrl?: string;
  readonly store: TransactionSenderStore;
  readonly lock: TransactionSenderLock;
  readonly maxPriorityFeePerGas?: bigint;
  readonly maxFeeFloorPerGas?: bigint;
  readonly baseFeeMultiplier?: bigint;
  readonly maxRetries?: number;
  readonly retryDelayMs?: number;
  readonly rpcTimeoutMs?: number;
  readonly replacementAfterMs?: number;
  readonly externalNonceConfirmationMs?: number;
  readonly onExternalNonceSuperseded?: (
    record: PendingTransaction,
  ) => Promise<void>;
}

export interface TransactionSender {
  readonly address: Address;
  send(
    businessKey: string,
    request: TransactionSenderRequest,
    options?: TransactionSendOptions,
  ): Promise<PendingTransaction>;
  resume(businessKey: string): Promise<PendingTransaction | undefined>;
  waitForReceipt(
    businessKey: string,
    timeoutMs: number,
  ): Promise<PendingTransaction | undefined>;
}

type RpcFailure =
  | 'transient'
  | 'fee-too-low'
  | 'already-known'
  | 'nonce-too-low'
  | 'receipt-not-found'
  | 'wrong-chain'
  | 'rejected';

const rpcFailureMessages: Record<RpcFailure, string> = {
  transient: '瞬时故障重试次数已耗尽',
  'fee-too-low': '交易手续费不足',
  'already-known': '原始交易已存在',
  'nonce-too-low': '交易 nonce 已被链上消耗',
  'receipt-not-found': '未查到交易回执',
  'wrong-chain': '配置的链 ID 与 RPC 不一致',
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
      (typeof entry.status === 'number' &&
        entry.status >= 500 &&
        entry.status <= 599) ||
      entry.name === 'TimeoutError' ||
      entry.name === 'AbortError' ||
      entry.name === 'SocketClosedError' ||
      /(?:too many requests|rate limit|timed out|timeout|unexpected eof|tls[^\n]*eof|socket hang up|socket has been closed|connection (?:closed|reset|aborted|interrupted|terminated)|fetch failed)/i.test(
        errorText(entry),
      ),
  );
}

function classifyRpcFailure(error: unknown): RpcFailure {
  if (error instanceof TransactionRpcError) return error.kind;
  if (error instanceof TransactionReceiptNotFoundError)
    return 'receipt-not-found';
  if (isTransientTransactionRpcError(error)) return 'transient';
  const text = errorChain(error).map(errorText).join('\n');
  if (/\b(?:already known|already imported|known transaction)\b/i.test(text))
    return 'already-known';
  if (
    /\b(?:nonce too low|nonce is too low|nonce has already been used)\b/i.test(
      text,
    )
  )
    return 'nonce-too-low';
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
    fallbackRpcUrl,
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
    externalNonceConfirmationMs = 120_000,
    onExternalNonceSuperseded,
  } = options;

  for (const value of [
    chainId,
    maxRetries,
    retryDelayMs,
    rpcTimeoutMs,
    replacementAfterMs,
    externalNonceConfirmationMs,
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
  const endpoints = [
    ...new Set([rpcUrl, ...(fallbackRpcUrl ? [fallbackRpcUrl] : [])]),
  ].map((url) => ({
    rpc: createPublicClient({
      transport: http(url, { retryCount: 0, timeout: rpcTimeoutMs }),
    }),
    verified: false,
  }));
  type Rpc = (typeof endpoints)[number]['rpc'];

  async function invokeRpc<T>(
    endpoint: (typeof endpoints)[number],
    call: (rpc: Rpc) => Promise<T>,
  ) {
    if (!endpoint.verified) {
      if ((await endpoint.rpc.getChainId()) !== chainId)
        throw new TransactionRpcError('read', 'wrong-chain');
      endpoint.verified = true;
    }
    return call(endpoint.rpc);
  }

  async function retryRpc<T>(
    call: (rpc: Rpc) => Promise<T>,
    {
      transactionHash,
      deadline = Infinity,
      requireAllReceiptMisses = false,
    }: {
      transactionHash?: Hash;
      deadline?: number;
      requireAllReceiptMisses?: boolean;
    } = {},
  ): Promise<T> {
    let waitMs = Math.min(retryDelayMs, 2_147_483_647);
    const phase = transactionHash ? 'broadcast' : 'read';
    for (let retry = 0; retry <= maxRetries && Date.now() < deadline; retry++) {
      let missingReceipts = 0;
      for (const [index, endpoint] of endpoints.entries()) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        const timer = Number.isFinite(deadline)
          ? new AbortController()
          : undefined;
        try {
          if (!timer) return await invokeRpc(endpoint, call);
          return await Promise.race([
            invokeRpc(endpoint, call),
            delay(
              Math.ceil(remaining / (endpoints.length - index)),
              undefined,
              { signal: timer.signal },
            ).then(() => {
              throw new TransactionRpcError(
                phase,
                'transient',
                transactionHash,
              );
            }),
          ]);
        } catch (error) {
          const kind = classifyRpcFailure(error);
          if (kind === 'receipt-not-found') missingReceipts++;
          else if (kind !== 'transient')
            // viem 的原始错误可能含 RPC 凭据或已签名的请求体。
            throw new TransactionRpcError(phase, kind, transactionHash);
        } finally {
          timer?.abort();
        }
      }
      if (
        missingReceipts > 0 &&
        (!requireAllReceiptMisses || missingReceipts === endpoints.length)
      )
        throw new TransactionRpcError(phase, 'receipt-not-found');
      if (retry < maxRetries && waitMs > 0 && Date.now() < deadline)
        await delay(Math.min(waitMs, deadline - Date.now()));
      waitMs = Math.min(waitMs * 2, 2_147_483_647);
    }
    throw new TransactionRpcError(phase, 'transient', transactionHash);
  }

  async function getFees(previous?: TransactionFees): Promise<TransactionFees> {
    const { baseFeePerGas } = await retryRpc((rpc) =>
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
    options?: { deadline?: number; requireAllReceiptMisses?: boolean },
  ): Promise<PendingTransaction> {
    let unknownReceipt: TransactionRpcError | undefined;
    for (const { hash } of record.attempts) {
      let receipt: TransactionReceipt;
      try {
        receipt = await retryRpc(
          (rpc) => rpc.getTransactionReceipt({ hash }),
          options,
        );
      } catch (error) {
        if (error instanceof TransactionRpcError) {
          if (error.kind === 'receipt-not-found') continue;
          if (options?.requireAllReceiptMisses && error.kind === 'transient') {
            unknownReceipt ??= error;
            continue;
          }
        }
        throw error;
      }
      if (receipt.transactionHash !== hash)
        throw new Error('RPC 返回的交易回执哈希不一致');
      const status = receipt.status === 'success' ? 'confirmed' : 'reverted';
      const resolved: PendingTransaction = {
        ...record,
        ...(record.externalNonceObservedAt === undefined
          ? {}
          : { externalNonceObservedAt: undefined }),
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
    if (unknownReceipt) throw unknownReceipt;
    return record;
  }

  async function observeExternalNonce(
    record: PendingTransaction,
  ): Promise<PendingTransaction> {
    const { externalNonceObservedAt } = record;
    const latestNonce = await retryRpc((rpc) =>
      rpc.getTransactionCount({ address: from, blockTag: 'latest' }),
    );
    // 滞后节点可能返回较旧的 nonce，首次观测后继续保留签名保护。
    if (latestNonce <= record.nonce) return record;

    const now = Date.now();
    const observedAt = externalNonceObservedAt ?? now;
    const observed = { ...record, externalNonceObservedAt: observedAt };
    if (externalNonceObservedAt === undefined) await store.update(observed);
    if (now - observedAt < externalNonceConfirmationMs) return observed;
    // 终态需要所有配置节点都确认各哈希缺少回执，节点故障时保留签名保护。
    const resolved = await reconcile(observed, {
      requireAllReceiptMisses: true,
    });
    if (resolved.status !== 'pending') return resolved;
    const superseded: PendingTransaction = {
      ...observed,
      status: 'superseded_external',
    };
    // 先写入可去重的告警。失败时保留待确认记录，恢复流程会再尝试。
    await onExternalNonceSuperseded?.(superseded);
    await store.update(superseded);
    return superseded;
  }

  function canBroadcast(record: PendingTransaction) {
    return (
      record.status === 'pending' &&
      record.externalNonceObservedAt === undefined
    );
  }

  async function broadcast(
    record: PendingTransaction,
    deferReceipt = false,
  ): Promise<PendingTransaction> {
    const active = currentAttempt(record);
    try {
      const hash = await retryRpc(
        (rpc) =>
          rpc.sendRawTransaction({
            serializedTransaction: active.rawTransaction,
          }),
        { transactionHash: active.hash },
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
        if (
          error instanceof TransactionRpcError &&
          error.kind === 'nonce-too-low'
        ) {
          const observed = await observeExternalNonce(resolved);
          if (!canBroadcast(observed)) return observed;
        }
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
    return deferReceipt ? sent : reconcile(sent);
  }

  return {
    address: from,

    async send(
      businessKey: string,
      request: TransactionSenderRequest,
      { deferReceipt }: TransactionSendOptions = {},
    ): Promise<PendingTransaction> {
      return lock.withLock(from, async () => {
        const existing = await store.findByBusinessKey(businessKey);
        if (existing) {
          if (existing.chainId !== chainId)
            throw new Error('业务键关联的交易链 ID 不匹配');
          return existing;
        }
        const nonce = await retryRpc((rpc) =>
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
          (await retryRpc((rpc) =>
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
        return broadcast(record, deferReceipt);
      });
    },

    async resume(businessKey: string): Promise<PendingTransaction | undefined> {
      return lock.withLock(from, async () => {
        let record = await store.findByBusinessKey(businessKey);
        if (!record) return undefined;
        if (record.chainId !== chainId)
          throw new Error('业务键关联的交易链 ID 不匹配');
        if (record.status !== 'pending') return record;
        if (!isAddressEqual(record.from, from))
          throw new Error('待确认交易的发送地址不匹配');
        record = await reconcile(record);
        if (record.status !== 'pending') return record;
        record = await observeExternalNonce(record);
        if (!canBroadcast(record)) return record;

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
        // 提价前重新核对回执与链上 nonce，避免已消耗的 nonce 再签名。
        record = await reconcile(record);
        if (record.status !== 'pending') return record;
        record = await observeExternalNonce(record);
        if (!canBroadcast(record)) return record;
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

    async waitForReceipt(businessKey, timeoutMs) {
      if (
        !Number.isSafeInteger(timeoutMs) ||
        timeoutMs < 0 ||
        timeoutMs > 2_147_483_647
      )
        throw new RangeError('等待回执时限必须为非负整数毫秒数');
      const deadline = Date.now() + timeoutMs;
      return lock.withLock(from, async () => {
        let record = await store.findByBusinessKey(businessKey);
        if (!record || record.status !== 'pending') return record;
        if (record.chainId !== chainId || !isAddressEqual(record.from, from))
          throw new Error('待确认交易的链 ID 或发送地址不匹配');
        while (Date.now() < deadline) {
          try {
            record = await reconcile(record, { deadline });
            if (record.status !== 'pending') return record;
          } catch (error) {
            if (
              !(error instanceof TransactionRpcError) ||
              error.kind !== 'transient'
            )
              throw error;
          }
          const remaining = deadline - Date.now();
          if (remaining > 0) await delay(Math.min(200, remaining));
        }
        return record;
      });
    },
  };
}
