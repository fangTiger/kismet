CREATE TYPE "public"."question_status" AS ENUM('unresolved', 'resolved', 'finalised', 'timeout');--> statement-breakpoint
CREATE TYPE "public"."resolution_kind" AS ENUM('resolve', 'unresolve', 'emergency', 'finalise', 'timeout');--> statement-breakpoint
CREATE TYPE "public"."trade_side" AS ENUM('buy', 'sell');--> statement-breakpoint
CREATE TYPE "public"."usdc_flow_kind" AS ENUM('accounted', 'zero-supply', 'external', 'skim');--> statement-breakpoint
CREATE TYPE "public"."alert_level" AS ENUM('info', 'warning', 'critical');--> statement-breakpoint
CREATE TYPE "public"."pending_tx_status" AS ENUM('pending', 'confirmed', 'reverted');--> statement-breakpoint
CREATE TYPE "public"."question_bank_status" AS ENUM('draft', 'scheduled', 'opened', 'failed');--> statement-breakpoint
CREATE TYPE "public"."transaction_attempt_status" AS ENUM('signed', 'broadcast', 'replaced', 'confirmed', 'reverted');--> statement-breakpoint
CREATE TABLE "badge" (
	"chain_id" integer NOT NULL,
	"tx_hash" text NOT NULL,
	"log_index" integer NOT NULL,
	"block_number" bigint NOT NULL,
	"block_timestamp" bigint NOT NULL,
	"transaction_index" integer NOT NULL,
	"badge" text NOT NULL,
	"recipient" text NOT NULL,
	"badge_type" numeric(78, 0) NOT NULL,
	"token_id" numeric(78, 0) NOT NULL,
	CONSTRAINT "badge_chain_id_badge_token_id_pk" PRIMARY KEY("chain_id","badge","token_id")
);
--> statement-breakpoint
CREATE TABLE "claim" (
	"chain_id" integer NOT NULL,
	"tx_hash" text NOT NULL,
	"log_index" integer NOT NULL,
	"block_number" bigint NOT NULL,
	"block_timestamp" bigint NOT NULL,
	"transaction_index" integer NOT NULL,
	"market" text NOT NULL,
	"token_id" numeric(78, 0) NOT NULL,
	"claimant" text NOT NULL,
	"receiver" text NOT NULL,
	"ot_burned" numeric(78, 0) NOT NULL,
	"payout" numeric(78, 0) NOT NULL,
	CONSTRAINT "claim_chain_id_tx_hash_log_index_pk" PRIMARY KEY("chain_id","tx_hash","log_index")
);
--> statement-breakpoint
CREATE TABLE "curve_snapshot" (
	"chain_id" integer NOT NULL,
	"address" text NOT NULL,
	"c1" numeric(78, 0) NOT NULL,
	"c2" numeric(78, 0) NOT NULL,
	"start" numeric(78, 0) NOT NULL,
	CONSTRAINT "curve_snapshot_chain_id_address_pk" PRIMARY KEY("chain_id","address")
);
--> statement-breakpoint
CREATE TABLE "dispute" (
	"chain_id" integer NOT NULL,
	"tx_hash" text NOT NULL,
	"log_index" integer NOT NULL,
	"block_number" bigint NOT NULL,
	"block_timestamp" bigint NOT NULL,
	"transaction_index" integer NOT NULL,
	"question_id" text NOT NULL,
	"owner" text NOT NULL,
	"answer_proposed" numeric(78, 0) NOT NULL,
	"update" text NOT NULL,
	CONSTRAINT "dispute_chain_id_tx_hash_log_index_pk" PRIMARY KEY("chain_id","tx_hash","log_index")
);
--> statement-breakpoint
CREATE TABLE "governance_event" (
	"chain_id" integer NOT NULL,
	"tx_hash" text NOT NULL,
	"log_index" integer NOT NULL,
	"block_number" bigint NOT NULL,
	"block_timestamp" bigint NOT NULL,
	"transaction_index" integer NOT NULL,
	"address" text NOT NULL,
	"event_name" text NOT NULL,
	"args" jsonb NOT NULL,
	CONSTRAINT "governance_event_chain_id_tx_hash_log_index_pk" PRIMARY KEY("chain_id","tx_hash","log_index")
);
--> statement-breakpoint
CREATE TABLE "holding" (
	"chain_id" integer NOT NULL,
	"market" text NOT NULL,
	"token_id" numeric(78, 0) NOT NULL,
	"address" text NOT NULL,
	"amount" numeric(78, 0) NOT NULL,
	CONSTRAINT "holding_chain_id_market_token_id_address_pk" PRIMARY KEY("chain_id","market","token_id","address")
);
--> statement-breakpoint
CREATE TABLE "index_cursor" (
	"chain_id" integer PRIMARY KEY NOT NULL,
	"controller" text NOT NULL,
	"block_number" bigint NOT NULL,
	"block_timestamp" bigint,
	"head_block" bigint NOT NULL,
	"last_success_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "market" (
	"chain_id" integer NOT NULL,
	"market" text NOT NULL,
	"question_id" text NOT NULL,
	"collateral" text NOT NULL,
	"parent_token_id" numeric(78, 0) DEFAULT 0 NOT NULL,
	"curve" text NOT NULL,
	"timestamp_start" bigint NOT NULL,
	"total_market_cap" numeric(78, 0) DEFAULT 0 NOT NULL,
	CONSTRAINT "market_chain_id_market_pk" PRIMARY KEY("chain_id","market")
);
--> statement-breakpoint
CREATE TABLE "outcome_supply" (
	"chain_id" integer NOT NULL,
	"market" text NOT NULL,
	"token_id" numeric(78, 0) NOT NULL,
	"supply" numeric(78, 0) DEFAULT 0 NOT NULL,
	CONSTRAINT "outcome_supply_chain_id_market_token_id_pk" PRIMARY KEY("chain_id","market","token_id")
);
--> statement-breakpoint
CREATE TABLE "outcome" (
	"chain_id" integer NOT NULL,
	"question_id" text NOT NULL,
	"token_id" numeric(78, 0) NOT NULL,
	"name" text NOT NULL,
	"image_uri" text DEFAULT '' NOT NULL,
	CONSTRAINT "outcome_chain_id_question_id_token_id_pk" PRIMARY KEY("chain_id","question_id","token_id")
);
--> statement-breakpoint
CREATE TABLE "price_point" (
	"chain_id" integer NOT NULL,
	"tx_hash" text NOT NULL,
	"log_index" integer NOT NULL,
	"block_number" bigint NOT NULL,
	"block_timestamp" bigint NOT NULL,
	"transaction_index" integer NOT NULL,
	"market" text NOT NULL,
	"token_id" numeric(78, 0) NOT NULL,
	"supply" numeric(78, 0) NOT NULL,
	"price" numeric(78, 0) NOT NULL,
	CONSTRAINT "price_point_chain_id_tx_hash_log_index_pk" PRIMARY KEY("chain_id","tx_hash","log_index")
);
--> statement-breakpoint
CREATE TABLE "question_update" (
	"chain_id" integer NOT NULL,
	"tx_hash" text NOT NULL,
	"log_index" integer NOT NULL,
	"block_number" bigint NOT NULL,
	"block_timestamp" bigint NOT NULL,
	"transaction_index" integer NOT NULL,
	"question_id" text NOT NULL,
	"event_name" text NOT NULL,
	"args" jsonb NOT NULL,
	CONSTRAINT "question_update_chain_id_tx_hash_log_index_pk" PRIMARY KEY("chain_id","tx_hash","log_index")
);
--> statement-breakpoint
CREATE TABLE "question" (
	"chain_id" integer NOT NULL,
	"question_id" text NOT NULL,
	"oracle" text NOT NULL,
	"creator" text NOT NULL,
	"title" text NOT NULL,
	"image_uri" text DEFAULT '' NOT NULL,
	"timestamp_end" bigint NOT NULL,
	"ancillary_data" text NOT NULL,
	"answer" numeric(78, 0) DEFAULT 0 NOT NULL,
	"resolved_at" bigint,
	"last_unresolved_at" bigint,
	"finalised_at" bigint,
	"status" "question_status" DEFAULT 'unresolved' NOT NULL,
	CONSTRAINT "question_chain_id_question_id_pk" PRIMARY KEY("chain_id","question_id")
);
--> statement-breakpoint
CREATE TABLE "raw_event" (
	"chain_id" integer NOT NULL,
	"tx_hash" text NOT NULL,
	"log_index" integer NOT NULL,
	"block_number" bigint NOT NULL,
	"block_timestamp" bigint NOT NULL,
	"transaction_index" integer NOT NULL,
	"address" text NOT NULL,
	"data" text NOT NULL,
	"topics" jsonb NOT NULL,
	"market_pool_after" numeric(78, 0),
	"market_call" text,
	"collateral_from_market" boolean DEFAULT false NOT NULL,
	"collateral_to_market" boolean DEFAULT false NOT NULL,
	CONSTRAINT "raw_event_chain_id_tx_hash_log_index_pk" PRIMARY KEY("chain_id","tx_hash","log_index")
);
--> statement-breakpoint
CREATE TABLE "receipt_queue" (
	"chain_id" integer NOT NULL,
	"tx_hash" text NOT NULL,
	"block_number" bigint NOT NULL,
	"queued_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "receipt_queue_chain_id_tx_hash_pk" PRIMARY KEY("chain_id","tx_hash")
);
--> statement-breakpoint
CREATE TABLE "resolution" (
	"chain_id" integer NOT NULL,
	"tx_hash" text NOT NULL,
	"log_index" integer NOT NULL,
	"block_number" bigint NOT NULL,
	"block_timestamp" bigint NOT NULL,
	"transaction_index" integer NOT NULL,
	"question_id" text NOT NULL,
	"previous_answer" numeric(78, 0) NOT NULL,
	"answer" numeric(78, 0) NOT NULL,
	"kind" "resolution_kind" NOT NULL,
	"evidence_uri" text,
	CONSTRAINT "resolution_chain_id_tx_hash_log_index_pk" PRIMARY KEY("chain_id","tx_hash","log_index")
);
--> statement-breakpoint
CREATE TABLE "trade" (
	"chain_id" integer NOT NULL,
	"tx_hash" text NOT NULL,
	"log_index" integer NOT NULL,
	"block_number" bigint NOT NULL,
	"block_timestamp" bigint NOT NULL,
	"transaction_index" integer NOT NULL,
	"market" text NOT NULL,
	"token_id" numeric(78, 0) NOT NULL,
	"user" text NOT NULL,
	"side" "trade_side" NOT NULL,
	"collateral_amount" numeric(78, 0) NOT NULL,
	"protocol_fee" numeric(78, 0) NOT NULL,
	"integrator_fee" numeric(78, 0) NOT NULL,
	"ot_amount" numeric(78, 0) NOT NULL,
	CONSTRAINT "trade_chain_id_tx_hash_log_index_pk" PRIMARY KEY("chain_id","tx_hash","log_index")
);
--> statement-breakpoint
CREATE TABLE "usdc_flow" (
	"chain_id" integer NOT NULL,
	"tx_hash" text NOT NULL,
	"log_index" integer NOT NULL,
	"block_number" bigint NOT NULL,
	"block_timestamp" bigint NOT NULL,
	"transaction_index" integer NOT NULL,
	"market" text NOT NULL,
	"from" text NOT NULL,
	"to" text NOT NULL,
	"amount" numeric(78, 0) NOT NULL,
	"kind" "usdc_flow_kind" NOT NULL,
	CONSTRAINT "usdc_flow_chain_id_tx_hash_log_index_market_pk" PRIMARY KEY("chain_id","tx_hash","log_index","market")
);
--> statement-breakpoint
CREATE TABLE "alert" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "alert_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"level" "alert_level" NOT NULL,
	"type" text NOT NULL,
	"subject" text NOT NULL,
	"details" jsonb NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"count" integer DEFAULT 1 NOT NULL,
	"acknowledged_at" timestamp with time zone,
	"acknowledged_by" text,
	CONSTRAINT "alert_type_subject_unique" UNIQUE("type","subject")
);
--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "audit_log_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"chain_id" integer,
	"actor" text,
	"action" text NOT NULL,
	"params" jsonb NOT NULL,
	"tx_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job_lock" (
	"name" text PRIMARY KEY NOT NULL,
	"holder" text NOT NULL,
	"locked_until" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pending_tx" (
	"business_key" text PRIMARY KEY NOT NULL,
	"chain_id" integer NOT NULL,
	"from_address" text NOT NULL,
	"nonce" bigint NOT NULL,
	"status" "pending_tx_status" NOT NULL,
	"receipt" jsonb,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pending_tx_nonce_nonnegative" CHECK ("pending_tx"."nonce" >= 0)
);
--> statement-breakpoint
CREATE TABLE "question_bank" (
	"id" text PRIMARY KEY NOT NULL,
	"chain_title" text NOT NULL,
	"title" jsonb NOT NULL,
	"outcomes" jsonb NOT NULL,
	"category" text NOT NULL,
	"opens_at" timestamp with time zone NOT NULL,
	"closes_at" timestamp with time zone NOT NULL,
	"evidence_requirements" text NOT NULL,
	"ot_seed" numeric(78, 0) NOT NULL,
	"max_seed_spend" numeric(78, 0) NOT NULL,
	"status" "question_bank_status" DEFAULT 'draft' NOT NULL,
	"question_id" text,
	"market" text,
	"tx_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "question_bank_chain_title_unique" UNIQUE("chain_title"),
	CONSTRAINT "question_bank_outcomes_count" CHECK (jsonb_array_length("question_bank"."outcomes") between 2 and 32),
	CONSTRAINT "question_bank_time_range" CHECK ("question_bank"."opens_at" < "question_bank"."closes_at"),
	CONSTRAINT "question_bank_seed_positive" CHECK ("question_bank"."ot_seed" > 0 and "question_bank"."max_seed_spend" > 0)
);
--> statement-breakpoint
CREATE TABLE "transaction_attempt" (
	"business_key" text NOT NULL,
	"position" integer NOT NULL,
	"hash" text NOT NULL,
	"raw_transaction" text NOT NULL,
	"signed_at" bigint NOT NULL,
	"broadcast_at" bigint,
	"max_fee_per_gas" numeric(78, 0) NOT NULL,
	"max_priority_fee_per_gas" numeric(78, 0) NOT NULL,
	"replaces" text,
	"status" "transaction_attempt_status" NOT NULL,
	CONSTRAINT "transaction_attempt_business_key_position_pk" PRIMARY KEY("business_key","position"),
	CONSTRAINT "transaction_attempt_hash_unique" UNIQUE("hash"),
	CONSTRAINT "transaction_attempt_owner_hash_unique" UNIQUE("business_key","hash"),
	CONSTRAINT "transaction_attempt_position_nonnegative" CHECK ("transaction_attempt"."position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "invitation" (
	"chain_id" integer NOT NULL,
	"invitee" text NOT NULL,
	"inviter" text NOT NULL,
	"code" text NOT NULL,
	"binding_block" bigint NOT NULL,
	"signature" text NOT NULL,
	"bound_at" timestamp with time zone DEFAULT now() NOT NULL,
	"invalidated_at" timestamp with time zone,
	CONSTRAINT "invitation_chain_id_invitee_pk" PRIMARY KEY("chain_id","invitee"),
	CONSTRAINT "invitation_distinct_members" CHECK (lower("invitation"."invitee") <> lower("invitation"."inviter"))
);
--> statement-breakpoint
CREATE TABLE "invite_code" (
	"chain_id" integer NOT NULL,
	"code" text NOT NULL,
	"owner" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invite_code_chain_id_code_pk" PRIMARY KEY("chain_id","code"),
	CONSTRAINT "invite_code_owner_unique" UNIQUE("chain_id","owner"),
	CONSTRAINT "invite_code_binding_unique" UNIQUE("chain_id","code","owner")
);
--> statement-breakpoint
CREATE TABLE "nonce" (
	"nonce" text PRIMARY KEY NOT NULL,
	"chain_id" integer NOT NULL,
	"purpose" text NOT NULL,
	"address" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "rate_limit_counter" (
	"scope" text NOT NULL,
	"subject" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "rate_limit_counter_scope_subject_window_start_pk" PRIMARY KEY("scope","subject","window_start")
);
--> statement-breakpoint
CREATE TABLE "rule_version" (
	"version" text PRIMARY KEY NOT NULL,
	"config" jsonb NOT NULL,
	"effective_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "terms_consent" (
	"chain_id" integer NOT NULL,
	"address" text NOT NULL,
	"version" text NOT NULL,
	"content_hash" text NOT NULL,
	"signature" text NOT NULL,
	"accepted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "terms_consent_chain_id_address_version_pk" PRIMARY KEY("chain_id","address","version")
);
--> statement-breakpoint
CREATE TABLE "xp_week_result" (
	"chain_id" integer NOT NULL,
	"week_start" timestamp with time zone NOT NULL,
	"address" text NOT NULL,
	"volume" numeric(78, 0) NOT NULL,
	"holding_score" numeric(78, 0) NOT NULL,
	"xp" numeric(78, 0) NOT NULL,
	"referral_xp" numeric(78, 0) DEFAULT 0 NOT NULL,
	CONSTRAINT "xp_week_result_chain_id_week_start_address_pk" PRIMARY KEY("chain_id","week_start","address")
);
--> statement-breakpoint
CREATE TABLE "xp_week_snapshot" (
	"chain_id" integer NOT NULL,
	"week_start" timestamp with time zone NOT NULL,
	"rule_version" text NOT NULL,
	"config" jsonb NOT NULL,
	"config_checksum" text NOT NULL,
	"indexed_block" bigint NOT NULL,
	"settled_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "xp_week_snapshot_chain_id_week_start_pk" PRIMARY KEY("chain_id","week_start")
);
--> statement-breakpoint
ALTER TABLE "transaction_attempt" ADD CONSTRAINT "transaction_attempt_business_key_pending_tx_business_key_fk" FOREIGN KEY ("business_key") REFERENCES "public"."pending_tx"("business_key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transaction_attempt" ADD CONSTRAINT "transaction_attempt_replaces_fk" FOREIGN KEY ("business_key","replaces") REFERENCES "public"."transaction_attempt"("business_key","hash") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_code_owner_fk" FOREIGN KEY ("chain_id","code","inviter") REFERENCES "public"."invite_code"("chain_id","code","owner") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "xp_week_result" ADD CONSTRAINT "xp_week_result_snapshot_fk" FOREIGN KEY ("chain_id","week_start") REFERENCES "public"."xp_week_snapshot"("chain_id","week_start") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "xp_week_snapshot" ADD CONSTRAINT "xp_week_snapshot_rule_version_rule_version_version_fk" FOREIGN KEY ("rule_version") REFERENCES "public"."rule_version"("version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "badge_recipient_type_idx" ON "badge" USING btree ("chain_id","recipient","badge_type");--> statement-breakpoint
CREATE INDEX "claim_claimant_idx" ON "claim" USING btree ("chain_id","claimant","block_number");--> statement-breakpoint
CREATE INDEX "dispute_question_idx" ON "dispute" USING btree ("chain_id","question_id","block_number");--> statement-breakpoint
CREATE INDEX "governance_event_lookup_idx" ON "governance_event" USING btree ("chain_id","event_name","block_number","transaction_index","log_index");--> statement-breakpoint
CREATE INDEX "holding_address_idx" ON "holding" USING btree ("chain_id","address","market");--> statement-breakpoint
CREATE INDEX "market_question_idx" ON "market" USING btree ("chain_id","question_id");--> statement-breakpoint
CREATE INDEX "market_start_idx" ON "market" USING btree ("chain_id","timestamp_start");--> statement-breakpoint
CREATE INDEX "price_point_market_time_idx" ON "price_point" USING btree ("chain_id","market","token_id","block_timestamp");--> statement-breakpoint
CREATE INDEX "question_update_question_idx" ON "question_update" USING btree ("chain_id","question_id","block_number");--> statement-breakpoint
CREATE INDEX "question_status_end_idx" ON "question" USING btree ("chain_id","status","timestamp_end");--> statement-breakpoint
CREATE INDEX "raw_event_replay_idx" ON "raw_event" USING btree ("chain_id","block_number","transaction_index","log_index");--> statement-breakpoint
CREATE INDEX "receipt_queue_block_idx" ON "receipt_queue" USING btree ("chain_id","block_number");--> statement-breakpoint
CREATE INDEX "resolution_question_block_idx" ON "resolution" USING btree ("chain_id","question_id","block_number","transaction_index","log_index");--> statement-breakpoint
CREATE INDEX "trade_market_block_idx" ON "trade" USING btree ("chain_id","market","block_number","transaction_index","log_index");--> statement-breakpoint
CREATE INDEX "trade_user_block_idx" ON "trade" USING btree ("chain_id","user","block_number","transaction_index","log_index");--> statement-breakpoint
CREATE INDEX "trade_time_idx" ON "trade" USING btree ("chain_id","block_timestamp");--> statement-breakpoint
CREATE INDEX "usdc_flow_market_kind_idx" ON "usdc_flow" USING btree ("chain_id","market","kind","block_number");--> statement-breakpoint
CREATE INDEX "alert_recency_idx" ON "alert" USING btree ("last_seen_at");--> statement-breakpoint
CREATE INDEX "audit_log_actor_idx" ON "audit_log" USING btree ("actor","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "pending_tx_sender_nonce_unique" ON "pending_tx" USING btree (lower("from_address"),"nonce");--> statement-breakpoint
CREATE INDEX "pending_tx_status_idx" ON "pending_tx" USING btree ("chain_id","status","updated_at");--> statement-breakpoint
CREATE INDEX "question_bank_schedule_idx" ON "question_bank" USING btree ("status","opens_at");--> statement-breakpoint
CREATE INDEX "invitation_inviter_idx" ON "invitation" USING btree ("chain_id","inviter");--> statement-breakpoint
CREATE INDEX "nonce_expiry_idx" ON "nonce" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "rate_limit_expiry_idx" ON "rate_limit_counter" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "xp_week_result_address_idx" ON "xp_week_result" USING btree ("chain_id","address","week_start");