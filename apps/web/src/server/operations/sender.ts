import { and, asc, eq, sql } from 'drizzle-orm';
import {
  RpcDeadlineExceeded,
  TransactionNonceReservedError,
  type PendingTransaction,
  type TransactionSendOptions,
  type TransactionSender,
  type TransactionSenderLock,
  type TransactionSenderRequest,
  type TransactionSenderStore,
} from 'kismet-sdk/server';
import type { Database, DatabaseTransaction } from '../db/client';
import { pendingTx } from '../db/schema';
import type { AlertInput } from '../monitoring/alerts';
import { OperationError } from './errors';

export type ReportAlert = (input: AlertInput) => Promise<void>;

export const reportExternalNonce =
  (report: ReportAlert) =>
  async ({
    businessKey,
    chainId,
    from,
    nonce,
    attempts,
  }: PendingTransaction) => {
    await report({
      level: 'critical',
      type: 'transaction-nonce-superseded-external',
      subject: `${chainId}:${from.toLowerCase()}:${nonce}`,
      details: {
        businessKey,
        chainId,
        from,
        nonce,
        hashes: attempts.map(({ hash }) => hash),
        message: '热钱包 nonce 已被库外交易消耗，请人工核查链上交易及运营操作',
      },
      once: true,
    });
  };

export function createOperationsSender(
  db: Database,
  chainId: number,
  {
    sender,
    lock,
    store,
    verifyLease,
  }: {
    sender: TransactionSender;
    lock: TransactionSenderLock;
    store: TransactionSenderStore;
    verifyLease: (
      tx: DatabaseTransaction,
      from: TransactionSender['address'],
    ) => Promise<void>;
  },
  report: ReportAlert,
  deadline = Infinity,
) {
  const address = sender.address;
  const withWalletLock = <T>(task: () => Promise<T>) =>
    lock.withLock(address, task);

  async function reportNonce(
    error: TransactionNonceReservedError,
  ): Promise<never> {
    await report({
      level: 'warning',
      type: 'transaction-nonce-reserved',
      subject: address,
      details: {
        businessKey: error.businessKey,
        nonce: error.nonce,
        message: '热钱包 nonce 已被交易占用',
      },
    });
    throw new OperationError(409, '发送地址的 nonce 已被待处理交易占用');
  }

  async function resumePending() {
    if (Date.now() >= deadline) throw new RpcDeadlineExceeded();
    const rows = await db
      .select({ key: pendingTx.businessKey })
      .from(pendingTx)
      .where(
        and(
          eq(pendingTx.chainId, chainId),
          eq(pendingTx.status, 'pending'),
          sql`lower(${pendingTx.from}) = ${address.toLowerCase()}`,
        ),
      )
      .orderBy(asc(pendingTx.nonce));
    let failure: { error: unknown } | undefined;
    for (const { key } of rows) {
      if (Date.now() >= deadline) throw new RpcDeadlineExceeded(failure?.error);
      try {
        const record = await sender.resume(key);
        if (
          record?.status === 'pending' &&
          record.externalNonceObservedAt !== undefined
        )
          throw new OperationError(
            409,
            '正在核对热钱包 nonce 占用，请稍后再试',
          );
      } catch (error) {
        failure ??= { error };
      }
    }
    if (failure?.error instanceof TransactionNonceReservedError)
      await reportNonce(failure.error);
    if (failure) throw failure.error;
  }

  return {
    address,
    withWalletLock,
    verifyLease: (tx: DatabaseTransaction) => verifyLease(tx, address),
    resumePending: () => withWalletLock(resumePending),
    waitForReceipt: (key: string, timeoutMs: number) =>
      sender.waitForReceipt(key, timeoutMs),
    get: (key: string) => store.findByBusinessKey(key),
    // 保留已回退的 nonce、回执和替换链，释放超时结算的业务键以便重试。
    archiveReverted: (key: string, archiveKey: string) =>
      withWalletLock(() =>
        db.transaction(async (tx) => {
          await verifyLease(tx, address);
          const rows = await tx
            .update(pendingTx)
            .set({ businessKey: archiveKey })
            .where(
              and(
                eq(pendingTx.chainId, chainId),
                eq(pendingTx.businessKey, key),
                eq(pendingTx.status, 'reverted'),
                sql`lower(${pendingTx.from}) = ${address.toLowerCase()}`,
              ),
            )
            .returning({ key: pendingTx.businessKey });
          if (!rows.length)
            throw new OperationError(409, '待归档的回退交易已变化');
        }),
      ),
    send: (
      key: string,
      request: TransactionSenderRequest,
      options?: TransactionSendOptions,
    ) =>
      withWalletLock(async () => {
        await resumePending();
        try {
          return await sender.send(key, request, options);
        } catch (error) {
          if (error instanceof TransactionNonceReservedError)
            return reportNonce(error);
          throw error;
        }
      }),
  };
}
export type OperationsSender = ReturnType<typeof createOperationsSender>;
