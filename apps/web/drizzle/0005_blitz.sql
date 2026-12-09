CREATE TABLE "blitz_candle" (
	"source" text NOT NULL,
	"asset" text NOT NULL,
	"candle_time" bigint NOT NULL,
	"close" text NOT NULL,
	"submitted" boolean NOT NULL,
	"raw_keccak" text NOT NULL,
	CONSTRAINT "blitz_candle_source_asset_candle_time_pk" PRIMARY KEY("source","asset","candle_time")
);
--> statement-breakpoint
CREATE TABLE "blitz_payload" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"chain_id" integer NOT NULL,
	"verifying_contract" text NOT NULL,
	"t" bigint NOT NULL,
	"kind" text NOT NULL,
	"prices" jsonb,
	"evidence_hash" text NOT NULL,
	"evidence" text NOT NULL,
	"void_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "blitz_payload_domain_boundary" UNIQUE("chain_id","verifying_contract","t"),
	CONSTRAINT "blitz_payload_kind" CHECK (
    ("blitz_payload"."kind" = 'snapshot' and "blitz_payload"."prices" is not null and "blitz_payload"."void_reason" is null)
    or ("blitz_payload"."kind" = 'void' and "blitz_payload"."prices" is null and "blitz_payload"."void_reason" is not null)
  )
);
--> statement-breakpoint
CREATE TABLE "blitz_raw_response" (
	"raw_keccak" text PRIMARY KEY NOT NULL,
	"source" text NOT NULL,
	"pair" text NOT NULL,
	"request_url" text NOT NULL,
	"fetched_at" timestamp with time zone NOT NULL,
	"http_status" integer NOT NULL,
	"content_type" text,
	"raw_bytes" "bytea" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "blitz_settlement_cursor" (
	"chain_id" integer NOT NULL,
	"verifying_contract" text NOT NULL,
	"next_round" bigint NOT NULL,
	CONSTRAINT "blitz_settlement_cursor_chain_id_verifying_contract_pk" PRIMARY KEY("chain_id","verifying_contract")
);
--> statement-breakpoint
CREATE TABLE "blitz_signature" (
	"payload_id" uuid NOT NULL,
	"signer" text NOT NULL,
	"signature" text NOT NULL,
	CONSTRAINT "blitz_signature_payload_id_signer_pk" PRIMARY KEY("payload_id","signer")
);
--> statement-breakpoint
ALTER TABLE "blitz_candle" ADD CONSTRAINT "blitz_candle_raw_keccak_blitz_raw_response_raw_keccak_fk" FOREIGN KEY ("raw_keccak") REFERENCES "public"."blitz_raw_response"("raw_keccak") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "blitz_signature" ADD CONSTRAINT "blitz_signature_payload_id_blitz_payload_id_fk" FOREIGN KEY ("payload_id") REFERENCES "public"."blitz_payload"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "blitz_candle_time_idx" ON "blitz_candle" USING btree ("candle_time");