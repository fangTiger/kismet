import { bigint, integer, numeric, text, timestamp } from 'drizzle-orm/pg-core';
import type { Address, Hash, Hex } from 'viem';

export const address = (name: string) => text(name).$type<Address>();
export const hash = (name: string) => text(name).$type<Hash>();
export const hex = (name: string) => text(name).$type<Hex>();

// 区块高度和 Unix 秒用 bigint，链上金额和掩码保留 256 位精度。
export const height = (name: string) => bigint(name, { mode: 'bigint' });
export const amount = (name: string) =>
  numeric(name, { precision: 78, scale: 0, mode: 'bigint' });
export const dateTime = (name: string) =>
  timestamp(name, { withTimezone: true });

export const eventColumns = () => ({
  chainId: integer('chain_id').notNull(),
  txHash: hash('tx_hash').notNull(),
  logIndex: integer('log_index').notNull(),
  blockNumber: height('block_number').notNull(),
  blockTimestamp: height('block_timestamp').notNull(),
  transactionIndex: integer('transaction_index').notNull(),
});
