import { and, asc, eq, sql } from 'drizzle-orm';
import {
  TransactionNonceReservedError,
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
      try {
        await sender.resume(key);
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
    send: (key: string, request: TransactionSenderRequest) =>
      withWalletLock(async () => {
        await resumePending();
        try {
          return await sender.send(key, request);
        } catch (error) {
          if (error instanceof TransactionNonceReservedError)
            return reportNonce(error);
          throw error;
        }
      }),
  };
}
export type OperationsSender = ReturnType<typeof createOperationsSender>;
