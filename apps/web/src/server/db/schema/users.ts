import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
} from 'drizzle-orm/pg-core';
import { address, amount, dateTime, hash, height, hex } from './common';

export const ruleVersions = pgTable('rule_version', {
  version: text('version').primaryKey(),
  config: jsonb('config').$type<Record<string, unknown>>().notNull(),
  effectiveAt: dateTime('effective_at').notNull(),
  createdAt: dateTime('created_at').notNull().defaultNow(),
});

export const xpWeekSnapshots = pgTable(
  'xp_week_snapshot',
  {
    chainId: integer('chain_id').notNull(),
    weekStart: dateTime('week_start').notNull(),
    ruleVersion: text('rule_version')
      .notNull()
      .references(() => ruleVersions.version),
    config: jsonb('config').$type<Record<string, unknown>>().notNull(),
    configChecksum: hash('config_checksum').notNull(),
    indexedBlock: height('indexed_block').notNull(),
    settledAt: dateTime('settled_at').notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.chainId, table.weekStart] })],
);

export const xpWeekResults = pgTable(
  'xp_week_result',
  {
    chainId: integer('chain_id').notNull(),
    weekStart: dateTime('week_start').notNull(),
    address: address('address').notNull(),
    volume: amount('volume').notNull(),
    holdingScore: amount('holding_score').notNull(),
    blitzXp: amount('blitz_xp').notNull().default(sql`0`),
    xp: amount('xp').notNull(),
    referralXp: amount('referral_xp')
      .notNull()
      .default(sql`0`),
  },
  (table) => [
    primaryKey({ columns: [table.chainId, table.weekStart, table.address] }),
    foreignKey({
      columns: [table.chainId, table.weekStart],
      foreignColumns: [xpWeekSnapshots.chainId, xpWeekSnapshots.weekStart],
      name: 'xp_week_result_snapshot_fk',
    }),
    index('xp_week_result_address_idx').on(
      table.chainId,
      table.address,
      table.weekStart,
    ),
  ],
);

export const inviteCodes = pgTable(
  'invite_code',
  {
    chainId: integer('chain_id').notNull(),
    code: text('code').notNull(),
    owner: address('owner').notNull(),
    createdAt: dateTime('created_at').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.chainId, table.code] }),
    unique('invite_code_owner_unique').on(table.chainId, table.owner),
    unique('invite_code_binding_unique').on(
      table.chainId,
      table.code,
      table.owner,
    ),
  ],
);

export const invitations = pgTable(
  'invitation',
  {
    chainId: integer('chain_id').notNull(),
    invitee: address('invitee').notNull(),
    inviter: address('inviter').notNull(),
    code: text('code').notNull(),
    bindingBlock: height('binding_block').notNull(),
    signature: hex('signature').notNull(),
    boundAt: dateTime('bound_at').notNull().defaultNow(),
    invalidatedAt: dateTime('invalidated_at'),
  },
  (table) => [
    primaryKey({ columns: [table.chainId, table.invitee] }),
    foreignKey({
      columns: [table.chainId, table.code, table.inviter],
      foreignColumns: [
        inviteCodes.chainId,
        inviteCodes.code,
        inviteCodes.owner,
      ],
      name: 'invitation_code_owner_fk',
    }),
    check(
      'invitation_distinct_members',
      sql`lower(${table.invitee}) <> lower(${table.inviter})`,
    ),
    index('invitation_inviter_idx').on(table.chainId, table.inviter),
  ],
);

export const termsConsents = pgTable(
  'terms_consent',
  {
    chainId: integer('chain_id').notNull(),
    address: address('address').notNull(),
    version: text('version').notNull(),
    contentHash: hash('content_hash').notNull(),
    signature: hex('signature').notNull(),
    acceptedAt: dateTime('accepted_at').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.chainId, table.address, table.version] }),
  ],
);

export const nonces = pgTable(
  'nonce',
  {
    nonce: text('nonce').primaryKey(),
    chainId: integer('chain_id').notNull(),
    purpose: text('purpose').notNull(),
    messageHash: hash('message_hash'),
    address: address('address'),
    createdAt: dateTime('created_at').notNull().defaultNow(),
    expiresAt: dateTime('expires_at').notNull(),
    consumedAt: dateTime('consumed_at'),
  },
  (table) => [index('nonce_expiry_idx').on(table.expiresAt)],
);

export const rateLimitCounters = pgTable(
  'rate_limit_counter',
  {
    scope: text('scope').notNull(),
    subject: text('subject').notNull(),
    windowStart: dateTime('window_start').notNull(),
    count: integer('count').notNull().default(0),
    expiresAt: dateTime('expires_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.scope, table.subject, table.windowStart] }),
    index('rate_limit_expiry_idx').on(table.expiresAt),
  ],
);
