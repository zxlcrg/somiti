CREATE TABLE "loan_product_edit" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"reason" text,
	"changed_by" uuid NOT NULL,
	"device" text,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loan_product_edit_tenant_id_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "loan_product_edit_product_revision" UNIQUE("tenant_id","product_id","revision"),
	CONSTRAINT "loan_product_edit_revision_positive" CHECK ("loan_product_edit"."revision" > 0),
	CONSTRAINT "loan_product_edit_reason_length" CHECK (char_length("loan_product_edit"."reason") <= 500),
	CONSTRAINT "loan_product_edit_device_length" CHECK (char_length("loan_product_edit"."device") <= 200)
);
--> statement-breakpoint
CREATE TABLE "loan_product_edit_field" (
	"tenant_id" uuid NOT NULL,
	"edit_id" uuid NOT NULL,
	"field" text NOT NULL,
	"old_value" text,
	"new_value" text,
	CONSTRAINT "loan_product_edit_field_pk" PRIMARY KEY("tenant_id","edit_id","field"),
	CONSTRAINT "loan_product_edit_field_known" CHECK ("loan_product_edit_field"."field" IN ('name_en', 'name_bn', 'method', 'charge_label', 'rate_bp', 'frequency', 'min_amount', 'max_amount', 'max_installments', 'processing_fee_bp', 'allocation', 'late_fine', 'settlement_rebate_bp', 'guarantors', 'active')),
	CONSTRAINT "loan_product_edit_field_changed" CHECK ("loan_product_edit_field"."old_value" IS DISTINCT FROM "loan_product_edit_field"."new_value")
);
--> statement-breakpoint
ALTER TABLE "loan" ADD COLUMN "charge_label" "loan_charge_label" DEFAULT 'service_charge' NOT NULL;--> statement-breakpoint
ALTER TABLE "loan" ADD COLUMN "product_revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "loan_product" ADD COLUMN "revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "loan_product_edit" ADD CONSTRAINT "loan_product_edit_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_product_edit" ADD CONSTRAINT "loan_product_edit_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."loan_product"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_product_edit" ADD CONSTRAINT "loan_product_edit_changed_by_fk" FOREIGN KEY ("tenant_id","changed_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_product_edit_field" ADD CONSTRAINT "loan_product_edit_field_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_product_edit_field" ADD CONSTRAINT "loan_product_edit_field_edit_fk" FOREIGN KEY ("tenant_id","edit_id") REFERENCES "public"."loan_product_edit"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "loan_product_edit_tenant_changed_at" ON "loan_product_edit" USING btree ("tenant_id","changed_at");--> statement-breakpoint
CREATE INDEX "loan_by_product" ON "loan" USING btree ("tenant_id","product_id","status");--> statement-breakpoint
ALTER TABLE "loan_product" ADD CONSTRAINT "loan_product_revision_not_negative" CHECK ("loan_product"."revision" >= 0);