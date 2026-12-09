import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
} from 'drizzle-orm/pg-core';
import type { Hex } from 'viem';
import { address, amount, eventColumns, hash, height, hex } from './common';

const domain = () => ({
  chainId: integer('chain_id').notNull(),
  verifyingContract: address('verifying_contract').notNull(),
});
const checkpoint = () => ({
  ...domain(),
  blockNumber: height('block_number').notNull(),
  blockTimestamp: height('block_timestamp').notNull(),
  blockHash: hash('block_hash').notNull(),
});

export const blitzIndexCursor = pgTable(
  'blitz_index_cursor',
  checkpoint(),
  (table) => [
    primaryKey({ columns: [table.chainId, table.verifyingContract] }),
  ],
);

export const blitzIndexCheckpoints = pgTable(
  'blitz_index_checkpoint',
  checkpoint(),
  (table) => [
    primaryKey({
      columns: [table.chainId, table.verifyingContract, table.blockNumber],
    }),
  ],
);

export const blitzEvents = pgTable(
  'blitz_event',
  {
    ...eventColumns(),
    verifyingContract: address('verifying_contract').notNull(),
    blockHash: hash('block_hash').notNull(),
    data: hex('data').notNull(),
    topics: jsonb('topics').$type<readonly Hex[]>().notNull(),
    eventName: text('event_name').notNull(),
    args: jsonb('args').$type<Readonly<Record<string, unknown>>>().notNull(),
    roundId: amount('round_id'),
  },
  (table) => [
    primaryKey({ columns: [table.chainId, table.txHash, table.logIndex] }),
    index('blitz_event_replay_idx').on(
      table.chainId,
      table.verifyingContract,
      table.blockNumber,
      table.transactionIndex,
      table.logIndex,
    ),
    index('blitz_event_round_idx').on(
      table.chainId,
      table.verifyingContract,
      table.roundId,
    ),
    index('blitz_event_kind_idx').on(
      table.chainId,
      table.verifyingContract,
      table.eventName,
      table.blockNumber,
    ),
  ],
);

const zeroAmount = (name: string) =>
  amount(name)
    .notNull()
    .default(sql`0`);
const stakes = () => ({
  stake0: zeroAmount('stake_0'),
  stake1: zeroAmount('stake_1'),
  stake2: zeroAmount('stake_2'),
});

type Prices = [string, string, string];

export const blitzRounds = pgTable(
  'blitz_round',
  {
    ...domain(),
    roundId: amount('round_id').notNull(),
    close: height('close').notNull(),
    status: text('status')
      .$type<'pending' | 'settled' | 'refundable'>()
      .notNull()
      .default('pending'),
    ...stakes(),
    total: zeroAmount('total'),
    winnerMask: integer('winner_mask').notNull().default(0),
    fee: zeroAmount('fee'),
    payoutPool: zeroAmount('payout_pool'),
    startPrices: jsonb('start_prices').$type<Prices>(),
    endPrices: jsonb('end_prices').$type<Prices>(),
    evidenceHashStart: hash('evidence_hash_start'),
    evidenceHashEnd: hash('evidence_hash_end'),
    voidEvidenceHash: hash('void_evidence_hash'),
    voidReason: integer('void_reason'),
    settledAt: height('settled_at'),
    voidedAt: height('voided_at'),
    claimStarted: boolean('claim_started').notNull().default(false),
    paid: zeroAmount('paid'),
    dust: zeroAmount('dust'),
  },
  (table) => [
    primaryKey({
      columns: [table.chainId, table.verifyingContract, table.roundId],
    }),
    index('blitz_round_close_idx').on(
      table.chainId,
      table.verifyingContract,
      table.status,
      table.close,
    ),
  ],
);

export const blitzPositions = pgTable(
  'blitz_position',
  {
    ...domain(),
    roundId: amount('round_id').notNull(),
    user: address('user_address').notNull(),
    ...stakes(),
    claimed: boolean('claimed').notNull().default(false),
    claimedAmount: amount('claimed_amount'),
    isRefund: boolean('is_refund'),
  },
  (table) => [
    primaryKey({
      columns: [
        table.chainId,
        table.verifyingContract,
        table.roundId,
        table.user,
      ],
    }),
  ],
);
