ALTER TYPE "public"."pending_tx_status" ADD VALUE 'superseded_external';--> statement-breakpoint
ALTER TABLE "pending_tx" ADD COLUMN "external_nonce_observed_at" bigint;