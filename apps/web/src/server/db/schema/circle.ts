import {
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { address, dateTime, hash } from './common';

export const circleAccounts = pgTable('circle_account', {
  userId: text('user_id').primaryKey(),
  walletId: text('wallet_id').unique(),
  walletAddress: address('wallet_address').unique(),
  createdAt: dateTime('created_at').notNull(),
  lastSeenAt: dateTime('last_seen_at').notNull(),
  recoveryCodeHash: hash('recovery_code_hash').notNull().unique(),
});

export const circleSessions = pgTable(
  'circle_session',
  {
    tokenHash: hash('token_hash').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => circleAccounts.userId),
    expiresAt: dateTime('expires_at').notNull(),
    revokedAt: dateTime('revoked_at'),
  },
  (table) => [
    index('circle_session_user_idx').on(table.userId),
    index('circle_session_expiry_idx').on(table.expiresAt),
  ],
);

export const circleOperations = pgTable(
  'circle_operation',
  {
    userId: text('user_id')
      .notNull()
      .references(() => circleAccounts.userId),
    businessKey: text('business_key').notNull(),
    intentHash: hash('intent_hash').notNull(),
    attempt: integer('attempt').notNull().default(0),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    challengeId: text('challenge_id'),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.businessKey] }),
    uniqueIndex('circle_operation_challenge_idx').on(table.challengeId),
  ],
);
