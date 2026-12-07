CREATE TABLE "admin_session" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"chain_id" integer NOT NULL,
	"address" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "monitor_cursor" (
	"chain_id" integer PRIMARY KEY NOT NULL,
	"block_number" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "schedule_status" (
	"chain_id" integer PRIMARY KEY NOT NULL,
	"last_success_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "transaction_attempt" DROP CONSTRAINT "transaction_attempt_business_key_pending_tx_business_key_fk";
--> statement-breakpoint
ALTER TABLE "transaction_attempt" DROP CONSTRAINT "transaction_attempt_replaces_fk";
--> statement-breakpoint
ALTER TABLE "alert" ADD COLUMN "last_notified_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "admin_session_expiry_idx" ON "admin_session" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "transaction_attempt" ADD CONSTRAINT "transaction_attempt_business_key_pending_tx_business_key_fk" FOREIGN KEY ("business_key") REFERENCES "public"."pending_tx"("business_key") ON DELETE no action ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "transaction_attempt" ADD CONSTRAINT "transaction_attempt_replaces_fk" FOREIGN KEY ("business_key","replaces") REFERENCES "public"."transaction_attempt"("business_key","hash") ON DELETE no action ON UPDATE cascade;