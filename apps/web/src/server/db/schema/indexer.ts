import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
} from 'drizzle-orm/pg-core';
import type { Hex } from 'viem';
import {
  address,
  amount,
  dateTime,
  eventColumns,
  hash,
  height,
  hex,
} from './common';

export const indexCursor = pgTable('index_cursor', {
  chainId: integer('chain_id').primaryKey(),
  controller: address('controller').notNull(),
  blockNumber: height('block_number').notNull(),
  blockTimestamp: height('block_timestamp'),
  headBlock: height('head_block').notNull(),
  lastSuccessAt: dateTime('last_success_at'),
});

export const rawEvents = pgTable(
  'raw_event',
  {
    ...eventColumns(),
    address: address('address').notNull(),
    data: hex('data').notNull(),
    topics: jsonb('topics').$type<readonly Hex[]>().notNull(),
    marketPoolAfter: amount('market_pool_after'),
    marketCall: text('market_call').$type<'skim' | 'claim'>(),
    collateralFromMarket: boolean('collateral_from_market')
      .notNull()
      .default(false),
    collateralToMarket: boolean('collateral_to_market')
      .notNull()
      .default(false),
  },
  (table) => [
    primaryKey({ columns: [table.chainId, table.txHash, table.logIndex] }),
    index('raw_event_replay_idx').on(
      table.chainId,
      table.blockNumber,
      table.transactionIndex,
      table.logIndex,
    ),
  ],
);

export const questionStatus = pgEnum('question_status', [
  'unresolved',
  'resolved',
  'finalised',
  'timeout',
]);

export const questions = pgTable(
  'question',
  {
    chainId: integer('chain_id').notNull(),
    questionId: hash('question_id').notNull(),
    oracle: address('oracle').notNull(),
    creator: address('creator').notNull(),
    title: text('title').notNull(),
    imageUri: text('image_uri').notNull().default(''),
    timestampEnd: height('timestamp_end').notNull(),
    ancillaryData: hex('ancillary_data').notNull(),
    answer: amount('answer')
      .notNull()
      .default(sql`0`),
    resolvedAt: height('resolved_at'),
    lastUnresolvedAt: height('last_unresolved_at'),
    finalisedAt: height('finalised_at'),
    status: questionStatus('status').notNull().default('unresolved'),
  },
  (table) => [
    primaryKey({ columns: [table.chainId, table.questionId] }),
    index('question_status_end_idx').on(
      table.chainId,
      table.status,
      table.timestampEnd,
    ),
  ],
);

export const markets = pgTable(
  'market',
  {
    chainId: integer('chain_id').notNull(),
    market: address('market').notNull(),
    questionId: hash('question_id').notNull(),
    collateral: address('collateral').notNull(),
    parentTokenId: amount('parent_token_id')
      .notNull()
      .default(sql`0`),
    curve: address('curve').notNull(),
    timestampStart: height('timestamp_start').notNull(),
    totalMarketCap: amount('total_market_cap')
      .notNull()
      .default(sql`0`),
  },
  (table) => [
    primaryKey({ columns: [table.chainId, table.market] }),
    index('market_question_idx').on(table.chainId, table.questionId),
    index('market_start_idx').on(table.chainId, table.timestampStart),
  ],
);

export const outcomes = pgTable(
  'outcome',
  {
    chainId: integer('chain_id').notNull(),
    questionId: hash('question_id').notNull(),
    tokenId: amount('token_id').notNull(),
    name: text('name').notNull(),
    imageUri: text('image_uri').notNull().default(''),
  },
  (table) => [
    primaryKey({ columns: [table.chainId, table.questionId, table.tokenId] }),
  ],
);

export const outcomeSupplies = pgTable(
  'outcome_supply',
  {
    chainId: integer('chain_id').notNull(),
    market: address('market').notNull(),
    tokenId: amount('token_id').notNull(),
    supply: amount('supply')
      .notNull()
      .default(sql`0`),
  },
  (table) => [
    primaryKey({ columns: [table.chainId, table.market, table.tokenId] }),
  ],
);

export const holdings = pgTable(
  'holding',
  {
    chainId: integer('chain_id').notNull(),
    market: address('market').notNull(),
    tokenId: amount('token_id').notNull(),
    address: address('address').notNull(),
    amount: amount('amount').notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.chainId, table.market, table.tokenId, table.address],
    }),
    index('holding_address_idx').on(table.chainId, table.address, table.market),
  ],
);

export const tradeSide = pgEnum('trade_side', ['buy', 'sell']);

export const trades = pgTable(
  'trade',
  {
    ...eventColumns(),
    market: address('market').notNull(),
    tokenId: amount('token_id').notNull(),
    user: address('user').notNull(),
    side: tradeSide('side').notNull(),
    collateralAmount: amount('collateral_amount').notNull(),
    protocolFee: amount('protocol_fee').notNull(),
    integratorFee: amount('integrator_fee').notNull(),
    otAmount: amount('ot_amount').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.chainId, table.txHash, table.logIndex] }),
    index('trade_market_block_idx').on(
      table.chainId,
      table.market,
      table.blockNumber,
      table.transactionIndex,
      table.logIndex,
    ),
    index('trade_user_block_idx').on(
      table.chainId,
      table.user,
      table.blockNumber,
      table.transactionIndex,
      table.logIndex,
    ),
    index('trade_time_idx').on(table.chainId, table.blockTimestamp),
  ],
);

export const pricePoints = pgTable(
  'price_point',
  {
    ...eventColumns(),
    market: address('market').notNull(),
    tokenId: amount('token_id').notNull(),
    supply: amount('supply').notNull(),
    price: amount('price').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.chainId, table.txHash, table.logIndex] }),
    index('price_point_market_time_idx').on(
      table.chainId,
      table.market,
      table.tokenId,
      table.blockTimestamp,
    ),
  ],
);

export const resolutionKind = pgEnum('resolution_kind', [
  'resolve',
  'unresolve',
  'emergency',
  'finalise',
  'timeout',
]);

export const resolutions = pgTable(
  'resolution',
  {
    ...eventColumns(),
    questionId: hash('question_id').notNull(),
    previousAnswer: amount('previous_answer').notNull(),
    answer: amount('answer').notNull(),
    kind: resolutionKind('kind').notNull(),
    evidenceUri: text('evidence_uri'),
  },
  (table) => [
    primaryKey({ columns: [table.chainId, table.txHash, table.logIndex] }),
    index('resolution_question_block_idx').on(
      table.chainId,
      table.questionId,
      table.blockNumber,
      table.transactionIndex,
      table.logIndex,
    ),
  ],
);

export const questionUpdates = pgTable(
  'question_update',
  {
    ...eventColumns(),
    questionId: hash('question_id').notNull(),
    eventName: text('event_name').notNull(),
    args: jsonb('args').$type<Record<string, unknown>>().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.chainId, table.txHash, table.logIndex] }),
    index('question_update_question_idx').on(
      table.chainId,
      table.questionId,
      table.blockNumber,
    ),
  ],
);

export const disputes = pgTable(
  'dispute',
  {
    ...eventColumns(),
    questionId: hash('question_id').notNull(),
    owner: address('owner').notNull(),
    answerProposed: amount('answer_proposed').notNull(),
    update: hex('update').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.chainId, table.txHash, table.logIndex] }),
    index('dispute_question_idx').on(
      table.chainId,
      table.questionId,
      table.blockNumber,
    ),
  ],
);

export const claims = pgTable(
  'claim',
  {
    ...eventColumns(),
    market: address('market').notNull(),
    tokenId: amount('token_id').notNull(),
    claimant: address('claimant').notNull(),
    receiver: address('receiver').notNull(),
    otBurned: amount('ot_burned').notNull(),
    payout: amount('payout').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.chainId, table.txHash, table.logIndex] }),
    index('claim_claimant_idx').on(
      table.chainId,
      table.claimant,
      table.blockNumber,
    ),
  ],
);

export const badges = pgTable(
  'badge',
  {
    ...eventColumns(),
    badge: address('badge').notNull(),
    recipient: address('recipient').notNull(),
    badgeType: amount('badge_type').notNull(),
    tokenId: amount('token_id').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.chainId, table.badge, table.tokenId] }),
    index('badge_recipient_type_idx').on(
      table.chainId,
      table.recipient,
      table.badgeType,
    ),
  ],
);

export const governanceEvents = pgTable(
  'governance_event',
  {
    ...eventColumns(),
    address: address('address').notNull(),
    eventName: text('event_name').notNull(),
    args: jsonb('args').$type<Record<string, unknown>>().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.chainId, table.txHash, table.logIndex] }),
    index('governance_event_lookup_idx').on(
      table.chainId,
      table.eventName,
      table.blockNumber,
      table.transactionIndex,
      table.logIndex,
    ),
  ],
);

export const usdcFlowKind = pgEnum('usdc_flow_kind', [
  'accounted',
  'zero-supply',
  'external',
  'skim',
]);

export const usdcFlows = pgTable(
  'usdc_flow',
  {
    ...eventColumns(),
    market: address('market').notNull(),
    from: address('from').notNull(),
    to: address('to').notNull(),
    amount: amount('amount').notNull(),
    kind: usdcFlowKind('kind').notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.chainId, table.txHash, table.logIndex, table.market],
    }),
    index('usdc_flow_market_kind_idx').on(
      table.chainId,
      table.market,
      table.kind,
      table.blockNumber,
    ),
  ],
);

export const receiptQueue = pgTable(
  'receipt_queue',
  {
    chainId: integer('chain_id').notNull(),
    txHash: hash('tx_hash').notNull(),
    blockNumber: height('block_number').notNull(),
    blitz: address('blitz'),
    queuedAt: dateTime('queued_at').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.chainId, table.txHash] }),
    index('receipt_queue_block_idx').on(table.chainId, table.blockNumber),
  ],
);

export const curveSnapshots = pgTable(
  'curve_snapshot',
  {
    chainId: integer('chain_id').notNull(),
    address: address('address').notNull(),
    c1: amount('c1').notNull(),
    c2: amount('c2').notNull(),
    start: amount('start').notNull(),
  },
  (table) => [primaryKey({ columns: [table.chainId, table.address] })],
);
