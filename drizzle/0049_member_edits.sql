CREATE TABLE "member_edit" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"reason" text,
	"changed_by" uuid NOT NULL,
	"device" text,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_edit_tenant_id_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "member_edit_member_revision" UNIQUE("tenant_id","member_id","revision"),
	CONSTRAINT "member_edit_revision_positive" CHECK ("member_edit"."revision" > 0),
	CONSTRAINT "member_edit_reason_length" CHECK (char_length("member_edit"."reason") <= 500),
	CONSTRAINT "member_edit_device_length" CHECK (char_length("member_edit"."device") <= 200)
);
--> statement-breakpoint
CREATE TABLE "member_edit_field" (
	"tenant_id" uuid NOT NULL,
	"edit_id" uuid NOT NULL,
	"field" text NOT NULL,
	"old_value" text,
	"new_value" text,
	CONSTRAINT "member_edit_field_pk" PRIMARY KEY("tenant_id","edit_id","field"),
	CONSTRAINT "member_edit_field_known" CHECK ("member_edit_field"."field" IN ('name_en', 'name_bn', 'guardian_relation', 'guardian_name_en', 'guardian_name_bn', 'phone', 'nid', 'date_of_birth', 'address', 'comm_locale', 'branch_id')),
	CONSTRAINT "member_edit_field_changed" CHECK ("member_edit_field"."field" = 'nid' OR "member_edit_field"."old_value" IS DISTINCT FROM "member_edit_field"."new_value")
);
--> statement-breakpoint
ALTER TABLE "member" ADD COLUMN "revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "member_edit" ADD CONSTRAINT "member_edit_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_edit" ADD CONSTRAINT "member_edit_member_fk" FOREIGN KEY ("tenant_id","member_id") REFERENCES "public"."member"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_edit" ADD CONSTRAINT "member_edit_changed_by_fk" FOREIGN KEY ("tenant_id","changed_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_edit_field" ADD CONSTRAINT "member_edit_field_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_edit_field" ADD CONSTRAINT "member_edit_field_edit_fk" FOREIGN KEY ("tenant_id","edit_id") REFERENCES "public"."member_edit"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "member_edit_tenant_changed_at" ON "member_edit" USING btree ("tenant_id","changed_at");--> statement-breakpoint
CREATE INDEX "member_edit_tenant_changed_by" ON "member_edit" USING btree ("tenant_id","changed_by");--> statement-breakpoint
CREATE INDEX "member_edit_field_tenant_field" ON "member_edit_field" USING btree ("tenant_id","field");--> statement-breakpoint
ALTER TABLE "member" ADD CONSTRAINT "member_revision_not_negative" CHECK ("member"."revision" >= 0);