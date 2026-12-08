import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { address, amount, dateTime, hash, height, hex } from './common';

export const questionBankStatus = pgEnum('question_bank_status', [
  'draft',
  'scheduled',
  'opened',
  'failed',
]);

interface LocalizedText {
  zh: string;
  en: string;
}

export const questionBank = pgTable(
  'question_bank',
  {
    id: text('id').primaryKey(),
    chainTitle: text('chain_title').notNull().unique(),
    title: jsonb('title').$type<LocalizedText>().notNull(),
    outcomes: jsonb('outcomes').$type<LocalizedText[]>().notNull(),
    category: text('category').notNull(),
    imageUri: text('image_uri').notNull().default(''),
    opensAt: dateTime('opens_at').notNull(),
    closesAt: dateTime('closes_at').notNull(),
    evidenceRequirements: text('evidence_requirements').notNull(),
    otSeed: amount('ot_seed').notNull(),
    maxSeedSpend: amount('max_seed_spend').notNull(),
    status: questionBankStatus('status').notNull().default('draft'),
    questionId: hash('question_id'),
    market: address('market'),
    txHash: hash('tx_hash'),
    createdAt: dateTime('created_at').notNull().defaultNow(),
    updatedAt: dateTime('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('question_bank_schedule_idx').on(table.status, table.opensAt),
    check(
      'question_bank_outcomes_count',
      sql`jsonb_array_length(${table.outcomes}) between 2 and 32`,
    ),
    check(
      'question_bank_time_range',
      sql`${table.opensAt} < ${table.closesAt}`,
    ),
    check(
      'question_bank_seed_positive',
      sql`${table.otSeed} > 0 and ${table.maxSeedSpend} > 0`,
    ),
  ],
);

export const pendingTxStatus = pgEnum('pending_tx_status', [
  'pending',
  'confirmed',
  'reverted',
  'superseded_external',
]);
export const transactionAttemptStatus = pgEnum('transaction_attempt_status', [
  'signed',
  'broadcast',
  'replaced',
  'confirmed',
  'reverted',
]);

export const pendingTx = pgTable(
  'pending_tx',
  {
    businessKey: text('business_key').primaryKey(),
    chainId: integer('chain_id').notNull(),
    from: address('from_address').notNull(),
    nonce: height('nonce').notNull(),
    status: pendingTxStatus('status').notNull(),
    receipt: jsonb('receipt'),
    externalNonceObservedAt: height('external_nonce_observed_at'),
    updatedAt: dateTime('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('pending_tx_sender_nonce_unique').on(
      sql`lower(${table.from})`,
      table.nonce,
    ),
    index('pending_tx_status_idx').on(
      table.chainId,
      table.status,
      table.updatedAt,
    ),
    check('pending_tx_nonce_nonnegative', sql`${table.nonce} >= 0`),
  ],
);

export const transactionAttempts = pgTable(
  'transaction_attempt',
  {
    businessKey: text('business_key')
      .notNull()
      .references(() => pendingTx.businessKey, { onUpdate: 'cascade' }),
    position: integer('position').notNull(),
    hash: hash('hash').notNull().unique(),
    rawTransaction: hex('raw_transaction').notNull(),
    signedAt: height('signed_at').notNull(),
    broadcastAt: height('broadcast_at'),
    maxFeePerGas: amount('max_fee_per_gas').notNull(),
    maxPriorityFeePerGas: amount('max_priority_fee_per_gas').notNull(),
    replaces: hash('replaces'),
    status: transactionAttemptStatus('status').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.businessKey, table.position] }),
    unique('transaction_attempt_owner_hash_unique').on(
      table.businessKey,
      table.hash,
    ),
    foreignKey({
      columns: [table.businessKey, table.replaces],
      foreignColumns: [table.businessKey, table.hash],
      name: 'transaction_attempt_replaces_fk',
    }).onUpdate('cascade'),
    check(
      'transaction_attempt_position_nonnegative',
      sql`${table.position} >= 0`,
    ),
  ],
);

export const jobLock = pgTable('job_lock', {
  name: text('name').primaryKey(),
  holder: text('holder').notNull(),
  lockedUntil: dateTime('locked_until').notNull(),
});

export const alertLevel = pgEnum('alert_level', [
  'info',
  'warning',
  'critical',
]);

export const alerts = pgTable(
  'alert',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    level: alertLevel('level').notNull(),
    type: text('type').notNull(),
    subject: text('subject').notNull(),
    details: jsonb('details').$type<Record<string, unknown>>().notNull(),
    firstSeenAt: dateTime('first_seen_at').notNull().defaultNow(),
    lastSeenAt: dateTime('last_seen_at').notNull().defaultNow(),
    count: integer('count').notNull().default(1),
    lastNotifiedAt: dateTime('last_notified_at'),
    acknowledgedAt: dateTime('acknowledged_at'),
    acknowledgedBy: address('acknowledged_by'),
  },
  (table) => [
    unique('alert_type_subject_unique').on(table.type, table.subject),
    index('alert_recency_idx').on(table.lastSeenAt),
  ],
);

export const auditLog = pgTable(
  'audit_log',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    chainId: integer('chain_id'),
    actor: address('actor'),
    action: text('action').notNull(),
    params: jsonb('params').$type<Record<string, unknown>>().notNull(),
    txHash: hash('tx_hash'),
    createdAt: dateTime('created_at').notNull().defaultNow(),
  },
  (table) => [index('audit_log_actor_idx').on(table.actor, table.createdAt)],
);

export const adminSessions = pgTable(
  'admin_session',
  {
    tokenHash: hash('token_hash').primaryKey(),
    chainId: integer('chain_id').notNull(),
    address: address('address').notNull(),
    createdAt: dateTime('created_at').notNull().defaultNow(),
    expiresAt: dateTime('expires_at').notNull(),
    revokedAt: dateTime('revoked_at'),
  },
  (table) => [index('admin_session_expiry_idx').on(table.expiresAt)],
);

export const monitorCursor = pgTable('monitor_cursor', {
  chainId: integer('chain_id').primaryKey(),
  blockNumber: height('block_number').notNull(),
});

export const scheduleStatus = pgTable('schedule_status', {
  chainId: integer('chain_id').primaryKey(),
  lastSuccessAt: dateTime('last_success_at').notNull(),
});
