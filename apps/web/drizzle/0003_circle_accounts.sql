CREATE TABLE "circle_account" (
	"user_id" text PRIMARY KEY NOT NULL,
	"wallet_id" text,
	"wallet_address" text,
	"created_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"recovery_code_hash" text NOT NULL,
	CONSTRAINT "circle_account_wallet_id_unique" UNIQUE("wallet_id"),
	CONSTRAINT "circle_account_wallet_address_unique" UNIQUE("wallet_address"),
	CONSTRAINT "circle_account_recovery_code_hash_unique" UNIQUE("recovery_code_hash")
);
--> statement-breakpoint
CREATE TABLE "circle_operation" (
	"user_id" text NOT NULL,
	"business_key" text NOT NULL,
	"intent_hash" text NOT NULL,
	"attempt" integer DEFAULT 0 NOT NULL,
	"payload" jsonb NOT NULL,
	"challenge_id" text,
	CONSTRAINT "circle_operation_user_id_business_key_pk" PRIMARY KEY("user_id","business_key")
);
--> statement-breakpoint
CREATE TABLE "circle_session" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "nonce" ADD COLUMN "message_hash" text;--> statement-breakpoint
ALTER TABLE "circle_operation" ADD CONSTRAINT "circle_operation_user_id_circle_account_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."circle_account"("user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_session" ADD CONSTRAINT "circle_session_user_id_circle_account_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."circle_account"("user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "circle_operation_challenge_idx" ON "circle_operation" USING btree ("challenge_id");--> statement-breakpoint
CREATE INDEX "circle_session_user_idx" ON "circle_session" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "circle_session_expiry_idx" ON "circle_session" USING btree ("expires_at");