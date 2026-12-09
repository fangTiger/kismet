import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import type { BlitzAsset, BlitzSource } from '../../blitz/prices';
import type { VoidReason } from '../../blitz/evidence';
import { address, dateTime, hash, hex, height } from './common';

const bytea = customType<{ data: Uint8Array }>({ dataType: () => 'bytea' });
const seconds = (name: string) => bigint(name, { mode: 'number' });

export const blitzRawResponse = pgTable('blitz_raw_response', {
  rawKeccak: hash('raw_keccak').primaryKey(),
  source: text('source').$type<BlitzSource>().notNull(),
  pair: text('pair').notNull(),
  requestUrl: text('request_url').notNull(),
  fetchedAt: dateTime('fetched_at').notNull(),
  httpStatus: integer('http_status').notNull(),
  contentType: text('content_type'),
  rawBytes: bytea('raw_bytes').notNull(),
});

export const blitzCandle = pgTable(
  'blitz_candle',
  {
    source: text('source').$type<BlitzSource>().notNull(),
    asset: text('asset').$type<BlitzAsset>().notNull(),
    candleTime: seconds('candle_time').notNull(),
    close: text('close').notNull(),
    submitted: boolean('submitted').notNull(),
    rawKeccak: hash('raw_keccak')
      .notNull()
      .references(() => blitzRawResponse.rawKeccak),
  },
  (table) => [
    primaryKey({ columns: [table.source, table.asset, table.candleTime] }),
    index('blitz_candle_time_idx').on(table.candleTime),
  ],
);

export const blitzPayload = pgTable(
  'blitz_payload',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    chainId: integer('chain_id').notNull(),
    verifyingContract: address('verifying_contract').notNull(),
    t: seconds('t').notNull(),
    kind: text('kind').$type<'snapshot' | 'void'>().notNull(),
    prices: jsonb('prices').$type<[string, string, string]>(),
    evidenceHash: hash('evidence_hash').notNull(),
    evidence: text('evidence').notNull(),
    voidReason: text('void_reason').$type<VoidReason>(),
    createdAt: dateTime('created_at').notNull().defaultNow(),
  },
  (table) => [
    unique('blitz_payload_domain_boundary').on(
      table.chainId,
      table.verifyingContract,
      table.t,
    ),
    check(
      'blitz_payload_kind',
      sql`
    (${table.kind} = 'snapshot' and ${table.prices} is not null and ${table.voidReason} is null)
    or (${table.kind} = 'void' and ${table.prices} is null and ${table.voidReason} is not null)
  `,
    ),
  ],
);

export const blitzSignature = pgTable(
  'blitz_signature',
  {
    payloadId: uuid('payload_id')
      .notNull()
      .references(() => blitzPayload.id),
    signer: address('signer').notNull(),
    signature: hex('signature').notNull(),
  },
  (table) => [primaryKey({ columns: [table.payloadId, table.signer] })],
);

export const blitzSettlementCursor = pgTable(
  'blitz_settlement_cursor',
  {
    chainId: integer('chain_id').notNull(),
    verifyingContract: address('verifying_contract').notNull(),
    nextRound: height('next_round').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.chainId, table.verifyingContract] }),
  ],
);
