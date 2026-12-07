import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { and, asc, eq, sql, type SQL } from 'drizzle-orm';
import type {
  PendingTransaction,
  TransactionAttempt,
  TransactionSenderLock,
  TransactionSenderStore,
} from 'kismet-sdk/server';
import type { Address, TransactionReceipt } from 'viem';
import type { Database, DatabaseTransaction } from './client';
import { acquireLease, releaseLease, renewLease } from './locks';
import { jobLock, pendingTx, transactionAttempts } from './schema';

const LEASE_TTL_MS = 60_000;
const WAIT_LIMIT_MS = 30_000;

interface SenderLease {
  name: string;
  holder: string;
  lost: boolean;
}

function encodeReceipt(receipt: TransactionReceipt | undefined): unknown {
  if (!receipt) return null;
  return JSON.parse(
    JSON.stringify(receipt, (_, value: unknown) =>
      typeof value === 'bigint' ? { $bigint: value.toString() } : value,
    ),
  );
}

function decodeReceipt(receipt: unknown): TransactionReceipt {
  return JSON.parse(JSON.stringify(receipt), (_, value: unknown) => {
    if (
      value &&
      typeof value === 'object' &&
      '$bigint' in value &&
      typeof value.$bigint === 'string'
    )
      return BigInt(value.$bigint);
    return value;
  }) as TransactionReceipt;
}

function decodeAttempt(
  row: typeof transactionAttempts.$inferSelect,
): TransactionAttempt {
  const {
    hash,
    rawTransaction,
    signedAt,
    broadcastAt,
    maxFeePerGas,
    maxPriorityFeePerGas,
    replaces,
    status,
  } = row;
  return {
    hash,
    rawTransaction,
    signedAt: Number(signedAt),
    maxFeePerGas,
    maxPriorityFeePerGas,
    status,
    ...(broadcastAt === null ? {} : { broadcastAt: Number(broadcastAt) }),
    ...(replaces === null ? {} : { replaces }),
  };
}

/** 业务键、发送地址和 nonce 在单个部署数据库内全局唯一。 */
export function createDbTransactionSenderPersistence(
  db: Database,
  chainId: number,
): {
  store: TransactionSenderStore;
  lock: TransactionSenderLock;
  verifyLease: (tx: DatabaseTransaction, from: Address) => Promise<void>;
} {
  const leaseContext = new AsyncLocalStorage<SenderLease>();
  const lockName = (from: Address) =>
    `tx-sender:${chainId}:${from.toLowerCase()}`;

  async function read(
    predicate: SQL | undefined,
  ): Promise<PendingTransaction | undefined> {
    const rows = await db
      .select({ record: pendingTx, attempt: transactionAttempts })
      .from(pendingTx)
      .innerJoin(
        transactionAttempts,
        eq(pendingTx.businessKey, transactionAttempts.businessKey),
      )
      .where(and(eq(pendingTx.chainId, chainId), predicate))
      .orderBy(asc(transactionAttempts.position));
    const row = rows[0]?.record;
    if (!row) return undefined;
    return {
      businessKey: row.businessKey,
      chainId: row.chainId,
      from: row.from,
      nonce: Number(row.nonce),
      status: row.status,
      attempts: rows.map(({ attempt }) => decodeAttempt(attempt)),
      ...(row.receipt === null ? {} : { receipt: decodeReceipt(row.receipt) }),
      ...(row.externalNonceObservedAt === null
        ? {}
        : { externalNonceObservedAt: Number(row.externalNonceObservedAt) }),
    };
  }

  async function verifyLease(
    tx: DatabaseTransaction,
    from: Address,
  ): Promise<void> {
    const lease = leaseContext.getStore();
    if (!lease) return;
    if (lease.name !== lockName(from) || lease.lost)
      throw new Error('交易发送租约已失效或发送地址不匹配');
    // 对锁行加锁直至待发送记录提交，阻止失去租约的调用覆盖接任者的数据。
    const [validLease] = await tx
      .select({ name: jobLock.name })
      .from(jobLock)
      .where(
        and(
          eq(jobLock.name, lease.name),
          eq(jobLock.holder, lease.holder),
          sql`${jobLock.lockedUntil} > clock_timestamp()`,
        ),
      )
      .for('update');
    if (!validLease) throw new Error('交易发送租约已失效');
  }

  async function write(
    record: PendingTransaction,
    insert: boolean,
  ): Promise<void> {
    if (record.chainId !== chainId) throw new Error('待确认交易的链 ID 不匹配');
    if (!Number.isSafeInteger(record.nonce) || record.nonce < 0)
      throw new Error('待确认交易的 nonce 无效');
    if (!record.attempts.length) throw new Error('待确认交易缺少签名记录');

    await db.transaction(async (tx) => {
      await verifyLease(tx, record.from);
      const { businessKey, status, attempts } = record;
      const from = record.from.toLowerCase() as Address;
      const nonce = BigInt(record.nonce);
      const receipt = encodeReceipt(record.receipt);
      const externalNonceObservedAt =
        record.externalNonceObservedAt === undefined
          ? null
          : BigInt(record.externalNonceObservedAt);
      if (insert) {
        await tx
          .insert(pendingTx)
          .values({
            businessKey,
            chainId,
            from,
            nonce,
            status,
            receipt,
            externalNonceObservedAt,
          });
      } else {
        const [updated] = await tx
          .update(pendingTx)
          .set({
            status,
            receipt,
            externalNonceObservedAt,
            updatedAt: sql`clock_timestamp()`,
          })
          .where(
            and(
              eq(pendingTx.businessKey, businessKey),
              eq(pendingTx.chainId, chainId),
              eq(pendingTx.from, from),
              eq(pendingTx.nonce, nonce),
            ),
          )
          .returning({ businessKey: pendingTx.businessKey });
        if (!updated) throw new Error('待确认交易不存在或标识不匹配');
      }

      const previous = insert
        ? []
        : await tx
            .select()
            .from(transactionAttempts)
            .where(eq(transactionAttempts.businessKey, businessKey))
            .orderBy(asc(transactionAttempts.position));
      if (attempts.length < previous.length)
        throw new Error('不能缩短交易替换链');

      for (const [position, attempt] of attempts.entries()) {
        if (attempt.replaces !== attempts[position - 1]?.hash)
          throw new Error('交易替换链不连续');
        const row = {
          businessKey,
          position,
          hash: attempt.hash,
          rawTransaction: attempt.rawTransaction,
          signedAt: BigInt(attempt.signedAt),
          broadcastAt:
            attempt.broadcastAt === undefined
              ? null
              : BigInt(attempt.broadcastAt),
          maxFeePerGas: attempt.maxFeePerGas,
          maxPriorityFeePerGas: attempt.maxPriorityFeePerGas,
          replaces: attempt.replaces ?? null,
          status: attempt.status,
        };
        const stored = previous[position];
        if (!stored) {
          await tx.insert(transactionAttempts).values(row);
        } else {
          if (
            stored.hash !== row.hash ||
            stored.rawTransaction !== row.rawTransaction ||
            stored.replaces !== row.replaces ||
            stored.signedAt !== row.signedAt ||
            stored.maxFeePerGas !== row.maxFeePerGas ||
            stored.maxPriorityFeePerGas !== row.maxPriorityFeePerGas
          )
            throw new Error('不能更改已持久化的签名记录');
          if (
            stored.status !== row.status ||
            stored.broadcastAt !== row.broadcastAt
          ) {
            await tx
              .update(transactionAttempts)
              .set({ broadcastAt: row.broadcastAt, status: row.status })
              .where(
                and(
                  eq(transactionAttempts.businessKey, businessKey),
                  eq(transactionAttempts.position, position),
                ),
              );
          }
        }
      }
    });
  }

  return {
    verifyLease,
    store: {
      findByBusinessKey: (businessKey) =>
        read(eq(pendingTx.businessKey, businessKey)),
      findByNonce: (from, nonce) =>
        read(
          and(
            sql`lower(${pendingTx.from}) = ${from.toLowerCase()}`,
            eq(pendingTx.nonce, BigInt(nonce)),
          ),
        ),
      insert: (record) => write(record, true),
      update: (record) => write(record, false),
    },
    lock: {
      async withLock<T>(from: Address, task: () => Promise<T>): Promise<T> {
        const name = lockName(from);
        const active = leaseContext.getStore();
        // 业务流程持有同一地址的租约时，恢复和发送共享该租约。
        if (active?.name === name) {
          if (active.lost) throw new Error('交易发送租约已失效');
          return task();
        }
        const holder = randomUUID();
        const deadline = Date.now() + WAIT_LIMIT_MS;
        while (!(await acquireLease(db, name, holder, LEASE_TTL_MS))) {
          if (Date.now() >= deadline)
            throw new Error('等待同地址交易发送租约超时');
          await delay(100);
        }

        const lease = { name, holder, lost: false };
        const stop = new AbortController();
        const heartbeat = (async () => {
          try {
            while (!stop.signal.aborted) {
              await delay(LEASE_TTL_MS / 3, undefined, { signal: stop.signal });
              if (!(await renewLease(db, name, holder, LEASE_TTL_MS))) {
                lease.lost = true;
                return;
              }
            }
          } catch {
            if (!stop.signal.aborted) lease.lost = true;
          }
        })();

        try {
          const result = await leaseContext.run(lease, task);
          if (lease.lost) throw new Error('交易发送期间租约已失效');
          return result;
        } finally {
          stop.abort();
          await heartbeat;
          await releaseLease(db, name, holder);
        }
      },
    },
  };
}
