CREATE TYPE "public"."death_entry_kind" AS ENUM('shares', 'savings', 'loan', 'payee');--> statement-breakpoint
CREATE TYPE "public"."death_payee_source" AS ENUM('nominees', 'heirs');--> statement-breakpoint
CREATE TYPE "public"."death_proof" AS ENUM('death_certificate', 'local_certificate', 'hospital', 'other');--> statement-breakpoint
ALTER TYPE "public"."entry_source" ADD VALUE 'death_settlement' BEFORE 'day_close';--> statement-breakpoint
ALTER TYPE "public"."payment_method" ADD VALUE 'transfer';--> statement-breakpoint
CREATE TABLE "death_settlement" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"date_of_death" date NOT NULL,
	"proof_kind" "death_proof" NOT NULL,
	"proof_ref" text,
	"payee_source" "death_payee_source" NOT NULL,
	"heirship_ref" text,
	"recover_loans" boolean DEFAULT true NOT NULL,
	"note" text,
	"status" "voucher_status" DEFAULT 'pending' NOT NULL,
	"requested_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"submit_key" text NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"share_amount" bigint,
	"savings_amount" bigint,
	"loan_recovered" bigint,
	"paid_out" bigint,
	"loan_left_owing" bigint,
	"settled_on" date,
	CONSTRAINT "death_settlement_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "death_settlement_submit_key" UNIQUE("tenant_id","submit_key"),
	CONSTRAINT "death_settlement_proof_ref" CHECK ("death_settlement"."proof_ref" IS NULL OR length(trim("death_settlement"."proof_ref")) BETWEEN 1 AND 64),
	CONSTRAINT "death_settlement_heirship_ref" CHECK (("death_settlement"."payee_source" = 'heirs') = ("death_settlement"."heirship_ref" IS NOT NULL) AND ("death_settlement"."heirship_ref" IS NULL OR length(trim("death_settlement"."heirship_ref")) BETWEEN 1 AND 64)),
	CONSTRAINT "death_settlement_note" CHECK ("death_settlement"."note" IS NULL OR length("death_settlement"."note") <= 1000),
	CONSTRAINT "death_settlement_decision_complete" CHECK (("death_settlement"."status" = 'pending') = ("death_settlement"."decided_by" IS NULL) AND ("death_settlement"."decided_by" IS NULL) = ("death_settlement"."decided_at" IS NULL)),
	CONSTRAINT "death_settlement_approved_amounts" CHECK (("death_settlement"."status" = 'approved') = ("death_settlement"."settled_on" IS NOT NULL)
          AND ("death_settlement"."settled_on" IS NULL) = ("death_settlement"."share_amount" IS NULL)
          AND ("death_settlement"."settled_on" IS NULL) = ("death_settlement"."savings_amount" IS NULL)
          AND ("death_settlement"."settled_on" IS NULL) = ("death_settlement"."loan_recovered" IS NULL)
          AND ("death_settlement"."settled_on" IS NULL) = ("death_settlement"."paid_out" IS NULL)
          AND ("death_settlement"."settled_on" IS NULL) = ("death_settlement"."loan_left_owing" IS NULL)),
	CONSTRAINT "death_settlement_amounts" CHECK ("death_settlement"."settled_on" IS NULL OR ("death_settlement"."share_amount" >= 0 AND "death_settlement"."savings_amount" >= 0 AND "death_settlement"."loan_recovered" >= 0 AND "death_settlement"."paid_out" >= 0 AND "death_settlement"."loan_left_owing" >= 0
          AND "death_settlement"."share_amount" + "death_settlement"."savings_amount" = "death_settlement"."loan_recovered" + "death_settlement"."paid_out")),
	CONSTRAINT "death_settlement_death_not_after_settled" CHECK ("death_settlement"."settled_on" IS NULL OR "death_settlement"."date_of_death" <= "death_settlement"."settled_on"),
	CONSTRAINT "death_settlement_rejected_has_note" CHECK ("death_settlement"."status" <> 'rejected' OR length(trim(coalesce("death_settlement"."decision_note", ''))) > 0),
	CONSTRAINT "death_settlement_checker_not_maker" CHECK ("death_settlement"."status" NOT IN ('approved', 'rejected') OR "death_settlement"."decided_by" <> "death_settlement"."requested_by"),
	CONSTRAINT "death_settlement_cancelled_by_maker" CHECK ("death_settlement"."status" <> 'cancelled' OR "death_settlement"."decided_by" = "death_settlement"."requested_by")
);
--> statement-breakpoint
CREATE TABLE "death_settlement_entry" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"settlement_id" uuid NOT NULL,
	"kind" "death_entry_kind" NOT NULL,
	"savings_account_id" uuid,
	"loan_id" uuid,
	"payee_id" uuid,
	"amount" bigint NOT NULL,
	"journal_entry_id" uuid NOT NULL,
	CONSTRAINT "death_settlement_entry_journal" UNIQUE("tenant_id","journal_entry_id"),
	CONSTRAINT "death_settlement_entry_amount" CHECK ("death_settlement_entry"."amount" > 0),
	CONSTRAINT "death_settlement_entry_target" CHECK (("death_settlement_entry"."kind" = 'savings') = ("death_settlement_entry"."savings_account_id" IS NOT NULL)
          AND ("death_settlement_entry"."kind" = 'loan') = ("death_settlement_entry"."loan_id" IS NOT NULL)
          AND ("death_settlement_entry"."kind" = 'payee') = ("death_settlement_entry"."payee_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "death_settlement_payee" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"settlement_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"nominee_id" uuid,
	"name_en" text,
	"name_bn" text,
	"relation" "nominee_relation" NOT NULL,
	"phone" text,
	"date_of_birth" date,
	"minor" boolean DEFAULT false NOT NULL,
	"guardian_name_en" text,
	"guardian_name_bn" text,
	"share_bp" integer NOT NULL,
	"payment_method" "payment_method" NOT NULL,
	"payment_ref" text,
	CONSTRAINT "death_settlement_payee_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "death_settlement_payee_position" UNIQUE("tenant_id","settlement_id","position"),
	CONSTRAINT "death_settlement_payee_name" CHECK ("death_settlement_payee"."name_en" IS NOT NULL OR "death_settlement_payee"."name_bn" IS NOT NULL),
	CONSTRAINT "death_settlement_payee_share" CHECK ("death_settlement_payee"."share_bp" > 0 AND "death_settlement_payee"."share_bp" <= 10000),
	CONSTRAINT "death_settlement_payee_position_range" CHECK ("death_settlement_payee"."position" BETWEEN 1 AND 20),
	CONSTRAINT "death_settlement_payee_guardian" CHECK (NOT "death_settlement_payee"."minor" OR "death_settlement_payee"."guardian_name_en" IS NOT NULL OR "death_settlement_payee"."guardian_name_bn" IS NOT NULL),
	CONSTRAINT "death_settlement_payee_method" CHECK ("death_settlement_payee"."payment_method" IN ('cash', 'bank', 'mobile_wallet')),
	CONSTRAINT "death_settlement_payee_wallet_ref" CHECK ("death_settlement_payee"."payment_method" <> 'mobile_wallet' OR length(trim("death_settlement_payee"."payment_ref")) > 0),
	CONSTRAINT "death_settlement_payee_ref_length" CHECK ("death_settlement_payee"."payment_ref" IS NULL OR length("death_settlement_payee"."payment_ref") <= 64)
);
--> statement-breakpoint
ALTER TABLE "death_settlement" ADD CONSTRAINT "death_settlement_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "death_settlement" ADD CONSTRAINT "death_settlement_member_fk" FOREIGN KEY ("tenant_id","member_id") REFERENCES "public"."member"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "death_settlement" ADD CONSTRAINT "death_settlement_requested_by_fk" FOREIGN KEY ("tenant_id","requested_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "death_settlement" ADD CONSTRAINT "death_settlement_decided_by_fk" FOREIGN KEY ("tenant_id","decided_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "death_settlement_entry" ADD CONSTRAINT "death_settlement_entry_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "death_settlement_entry" ADD CONSTRAINT "death_settlement_entry_settlement_fk" FOREIGN KEY ("tenant_id","settlement_id") REFERENCES "public"."death_settlement"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "death_settlement_entry" ADD CONSTRAINT "death_settlement_entry_account_fk" FOREIGN KEY ("tenant_id","savings_account_id") REFERENCES "public"."savings_account"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "death_settlement_entry" ADD CONSTRAINT "death_settlement_entry_loan_fk" FOREIGN KEY ("tenant_id","loan_id") REFERENCES "public"."loan"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "death_settlement_entry" ADD CONSTRAINT "death_settlement_entry_payee_fk" FOREIGN KEY ("tenant_id","payee_id") REFERENCES "public"."death_settlement_payee"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "death_settlement_entry" ADD CONSTRAINT "death_settlement_entry_journal_fk" FOREIGN KEY ("tenant_id","journal_entry_id") REFERENCES "public"."journal_entry"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "death_settlement_payee" ADD CONSTRAINT "death_settlement_payee_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "death_settlement_payee" ADD CONSTRAINT "death_settlement_payee_settlement_fk" FOREIGN KEY ("tenant_id","settlement_id") REFERENCES "public"."death_settlement"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nominee" ADD CONSTRAINT "nominee_tenant_id" UNIQUE("tenant_id","id");--> statement-breakpoint
ALTER TABLE "death_settlement_payee" ADD CONSTRAINT "death_settlement_payee_nominee_fk" FOREIGN KEY ("tenant_id","nominee_id") REFERENCES "public"."nominee"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "death_settlement_one_pending" ON "death_settlement" USING btree ("tenant_id","member_id") WHERE "death_settlement"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "death_settlement_one_approved" ON "death_settlement" USING btree ("tenant_id","member_id") WHERE "death_settlement"."status" = 'approved';--> statement-breakpoint
CREATE INDEX "death_settlement_status" ON "death_settlement" USING btree ("tenant_id","status","created_at");--> statement-breakpoint
CREATE INDEX "death_settlement_entry_settlement" ON "death_settlement_entry" USING btree ("tenant_id","settlement_id");
