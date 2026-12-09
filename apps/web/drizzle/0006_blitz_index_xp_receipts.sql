CREATE TABLE "blitz_event" (
	"chain_id" integer NOT NULL,
	"tx_hash" text NOT NULL,
	"log_index" integer NOT NULL,
	"block_number" bigint NOT NULL,
	"block_timestamp" bigint NOT NULL,
	"transaction_index" integer NOT NULL,
	"verifying_contract" text NOT NULL,
	"block_hash" text NOT NULL,
	"data" text NOT NULL,
	"topics" jsonb NOT NULL,
	"event_name" text NOT NULL,
	"args" jsonb NOT NULL,
	"round_id" numeric(78, 0),
	CONSTRAINT "blitz_event_chain_id_tx_hash_log_index_pk" PRIMARY KEY("chain_id","tx_hash","log_index")
);
--> statement-breakpoint
CREATE TABLE "blitz_index_checkpoint" (
	"chain_id" integer NOT NULL,
	"verifying_contract" text NOT NULL,
	"block_number" bigint NOT NULL,
	"block_timestamp" bigint NOT NULL,
	"block_hash" text NOT NULL,
	CONSTRAINT "blitz_index_checkpoint_chain_id_verifying_contract_block_number_pk" PRIMARY KEY("chain_id","verifying_contract","block_number")
);
--> statement-breakpoint
CREATE TABLE "blitz_index_cursor" (
	"chain_id" integer NOT NULL,
	"verifying_contract" text NOT NULL,
	"block_number" bigint NOT NULL,
	"block_timestamp" bigint NOT NULL,
	"block_hash" text NOT NULL,
	CONSTRAINT "blitz_index_cursor_chain_id_verifying_contract_pk" PRIMARY KEY("chain_id","verifying_contract")
);
--> statement-breakpoint
CREATE TABLE "blitz_position" (
	"chain_id" integer NOT NULL,
	"verifying_contract" text NOT NULL,
	"round_id" numeric(78, 0) NOT NULL,
	"user_address" text NOT NULL,
	"stake_0" numeric(78, 0) DEFAULT 0 NOT NULL,
	"stake_1" numeric(78, 0) DEFAULT 0 NOT NULL,
	"stake_2" numeric(78, 0) DEFAULT 0 NOT NULL,
	"claimed" boolean DEFAULT false NOT NULL,
	"claimed_amount" numeric(78, 0),
	"is_refund" boolean,
	CONSTRAINT "blitz_position_chain_id_verifying_contract_round_id_user_address_pk" PRIMARY KEY("chain_id","verifying_contract","round_id","user_address")
);
--> statement-breakpoint
CREATE TABLE "blitz_round" (
	"chain_id" integer NOT NULL,
	"verifying_contract" text NOT NULL,
	"round_id" numeric(78, 0) NOT NULL,
	"close" bigint NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"stake_0" numeric(78, 0) DEFAULT 0 NOT NULL,
	"stake_1" numeric(78, 0) DEFAULT 0 NOT NULL,
	"stake_2" numeric(78, 0) DEFAULT 0 NOT NULL,
	"total" numeric(78, 0) DEFAULT 0 NOT NULL,
	"winner_mask" integer DEFAULT 0 NOT NULL,
	"fee" numeric(78, 0) DEFAULT 0 NOT NULL,
	"payout_pool" numeric(78, 0) DEFAULT 0 NOT NULL,
	"start_prices" jsonb,
	"end_prices" jsonb,
	"evidence_hash_start" text,
	"evidence_hash_end" text,
	"void_evidence_hash" text,
	"void_reason" integer,
	"settled_at" bigint,
	"voided_at" bigint,
	"claim_started" boolean DEFAULT false NOT NULL,
	"paid" numeric(78, 0) DEFAULT 0 NOT NULL,
	"dust" numeric(78, 0) DEFAULT 0 NOT NULL,
	CONSTRAINT "blitz_round_chain_id_verifying_contract_round_id_pk" PRIMARY KEY("chain_id","verifying_contract","round_id")
);
--> statement-breakpoint
ALTER TABLE "receipt_queue" ADD COLUMN "blitz" text;--> statement-breakpoint
ALTER TABLE "xp_week_result" ADD COLUMN "blitz_xp" numeric(78, 0) DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "blitz_event_replay_idx" ON "blitz_event" USING btree ("chain_id","verifying_contract","block_number","transaction_index","log_index");--> statement-breakpoint
CREATE INDEX "blitz_event_round_idx" ON "blitz_event" USING btree ("chain_id","verifying_contract","round_id");--> statement-breakpoint
CREATE INDEX "blitz_event_kind_idx" ON "blitz_event" USING btree ("chain_id","verifying_contract","event_name","block_number");--> statement-breakpoint
CREATE INDEX "blitz_round_close_idx" ON "blitz_round" USING btree ("chain_id","verifying_contract","status","close");