-- Loan product edits: every change is recorded by the database itself, with
-- who, when, why and the old and new value of each term. Running loans never
-- move: their terms were copied when the member applied; 0046's
-- loan_guard_update keeps them frozen, and loan_freeze_product_terms below
-- does the same for the charge word and the product revision.
--
-- Runs as somiti_owner. Reuses SM002 (append-only, 0001's forbid_change) and
-- SM022 (a change made without saying who made it, as in 0050).
-- SM023 is a new loan whose copied terms don't match its product (the product
-- changed while the application was being made: try again).
--
-- How an edit works: the app sets app.user_id (and optionally app.edit_reason
-- and app.device) for its transaction, then updates loan_product. The BEFORE
-- trigger bumps loan_product.revision; the AFTER trigger writes
-- loan_product_edit and one loan_product_edit_field row per changed column.
-- The app has SELECT only on the history tables.
--
-- Tracked columns, kept in step with the UPDATE grant at the bottom:
--   name_en, name_bn, method, charge_label, rate_bp, frequency, min_amount,
--   max_amount, max_installments, processing_fee_bp, allocation, late_fine,
--   settlement_rebate_bp, guarantors, active
-- tests/loan-product-edits.test.ts fails if a granted column is not tracked.
-- The code, created_by and created_at never change.

-- Loans made so far carry their product's charge word as it is today: it has
-- never been editable, so that is the word on their papers. 0051 gave them
-- product_revision 0, the only revision there has been.
-- One statement, so the guard can never be left switched off (this file runs in
-- the migrator's single transaction anyway).
DO $$
BEGIN
  ALTER TABLE loan DISABLE TRIGGER loan_guard_update;
  UPDATE loan l SET charge_label = p.charge_label
    FROM loan_product p
   WHERE p.tenant_id = l.tenant_id AND p.id = l.product_id AND l.charge_label <> p.charge_label;
  ALTER TABLE loan ENABLE TRIGGER loan_guard_update;
END
$$;
--> statement-breakpoint

-- The charge word and product revision are part of a loan's frozen terms.
CREATE FUNCTION loan_freeze_product_terms() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NEW.charge_label <> OLD.charge_label OR NEW.product_revision <> OLD.product_revision THEN
    RAISE EXCEPTION 'the terms of loan % cannot change', OLD.id USING ERRCODE = 'SM002';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER loan_freeze_product_terms BEFORE UPDATE ON loan
  FOR EACH ROW EXECUTE FUNCTION loan_freeze_product_terms();
--> statement-breakpoint

-- A new loan records the revision it was really made under, and the database
-- decides its charge word, whatever the INSERT says. Its copied money terms
-- must match the product as it is now: if an edit was saved while the
-- application was being made, the insert fails (SM023) instead of recording
-- old terms under a new revision. (The app also reads the product FOR SHARE.)
-- Imported loans keep the product's terms too, with no processing fee.
CREATE FUNCTION loan_stamp_product_revision() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
DECLARE
  p loan_product%ROWTYPE;
BEGIN
  SELECT * INTO p FROM loan_product WHERE tenant_id = NEW.tenant_id AND id = NEW.product_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'unknown loan product %', NEW.product_id USING ERRCODE = '23503';
  END IF;
  IF NEW.method <> p.method OR NEW.rate_bp <> p.rate_bp OR NEW.frequency <> p.frequency
     OR NEW.allocation <> p.allocation OR NEW.late_fine IS DISTINCT FROM p.late_fine
     OR NEW.settlement_rebate_bp <> p.settlement_rebate_bp THEN
    RAISE EXCEPTION 'loan product % changed while the loan was being made; try again', NEW.product_id USING ERRCODE = 'SM023';
  END IF;
  NEW.product_revision := p.revision;
  NEW.charge_label := p.charge_label;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER loan_stamp_product_revision BEFORE INSERT ON loan
  FOR EACH ROW EXECUTE FUNCTION loan_stamp_product_revision();
--> statement-breakpoint

CREATE FUNCTION loan_product_guard_update() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
DECLARE
  actor text := nullif(current_setting('app.user_id', true), '');
BEGIN
  IF NEW.id <> OLD.id OR NEW.tenant_id <> OLD.tenant_id OR NEW.code <> OLD.code
     OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'the code and creation of loan product % cannot change', OLD.id USING ERRCODE = 'SM002';
  END IF;

  IF NEW.name_en IS DISTINCT FROM OLD.name_en OR NEW.name_bn IS DISTINCT FROM OLD.name_bn
     OR NEW.method IS DISTINCT FROM OLD.method OR NEW.charge_label IS DISTINCT FROM OLD.charge_label
     OR NEW.rate_bp IS DISTINCT FROM OLD.rate_bp OR NEW.frequency IS DISTINCT FROM OLD.frequency
     OR NEW.min_amount IS DISTINCT FROM OLD.min_amount OR NEW.max_amount IS DISTINCT FROM OLD.max_amount
     OR NEW.max_installments IS DISTINCT FROM OLD.max_installments
     OR NEW.processing_fee_bp IS DISTINCT FROM OLD.processing_fee_bp
     OR NEW.allocation IS DISTINCT FROM OLD.allocation OR NEW.late_fine IS DISTINCT FROM OLD.late_fine
     OR NEW.settlement_rebate_bp IS DISTINCT FROM OLD.settlement_rebate_bp
     OR NEW.guarantors IS DISTINCT FROM OLD.guarantors OR NEW.active IS DISTINCT FROM OLD.active THEN
    IF actor IS NULL OR actor !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'a change to loan product % must name who made it (app.user_id)', OLD.id USING ERRCODE = 'SM022';
    END IF;
    NEW.revision := OLD.revision + 1;
  ELSE
    NEW.revision := OLD.revision;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER loan_product_guard_update BEFORE UPDATE ON loan_product
  FOR EACH ROW EXECUTE FUNCTION loan_product_guard_update();
--> statement-breakpoint

CREATE FUNCTION loan_product_start_revision() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  NEW.revision := 0;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER loan_product_start_revision BEFORE INSERT ON loan_product
  FOR EACH ROW EXECUTE FUNCTION loan_product_start_revision();
--> statement-breakpoint

-- SECURITY DEFINER so it can write the history tables the app may only read.
-- Still bound by the tenant_isolation policies (RLS is forced for the owner).
-- Values are stored as the database holds them (paisa, basis points, enum
-- names, true/false), so they can be read back exactly.
CREATE FUNCTION loan_product_record_edit() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
DECLARE
  edit uuid;
BEGIN
  INSERT INTO loan_product_edit (tenant_id, product_id, revision, reason, changed_by, device)
  VALUES (
    NEW.tenant_id, NEW.id, NEW.revision,
    left(nullif(btrim(current_setting('app.edit_reason', true)), ''), 500),
    current_setting('app.user_id', true)::uuid,
    left(nullif(current_setting('app.device', true), ''), 200)
  )
  RETURNING id INTO edit;

  INSERT INTO loan_product_edit_field (tenant_id, edit_id, field, old_value, new_value)
  SELECT NEW.tenant_id, edit, f.field, f.old_value, f.new_value
    FROM (VALUES
      ('name_en', OLD.name_en, NEW.name_en),
      ('name_bn', OLD.name_bn, NEW.name_bn),
      ('method', OLD.method::text, NEW.method::text),
      ('charge_label', OLD.charge_label::text, NEW.charge_label::text),
      ('rate_bp', OLD.rate_bp::text, NEW.rate_bp::text),
      ('frequency', OLD.frequency::text, NEW.frequency::text),
      ('min_amount', OLD.min_amount::text, NEW.min_amount::text),
      ('max_amount', OLD.max_amount::text, NEW.max_amount::text),
      ('max_installments', OLD.max_installments::text, NEW.max_installments::text),
      ('processing_fee_bp', OLD.processing_fee_bp::text, NEW.processing_fee_bp::text),
      ('allocation', OLD.allocation::text, NEW.allocation::text),
      ('late_fine', OLD.late_fine::text, NEW.late_fine::text),
      ('settlement_rebate_bp', OLD.settlement_rebate_bp::text, NEW.settlement_rebate_bp::text),
      ('guarantors', OLD.guarantors::text, NEW.guarantors::text),
      ('active', OLD.active::text, NEW.active::text)
    ) AS f(field, old_value, new_value)
   WHERE f.old_value IS DISTINCT FROM f.new_value;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER loan_product_record_edit AFTER UPDATE ON loan_product
  FOR EACH ROW WHEN (NEW.revision <> OLD.revision) EXECUTE FUNCTION loan_product_record_edit();
--> statement-breakpoint
REVOKE ALL ON FUNCTION loan_product_record_edit() FROM PUBLIC;
--> statement-breakpoint

CREATE TRIGGER loan_product_edit_append_only BEFORE UPDATE OR DELETE ON loan_product_edit
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
--> statement-breakpoint
CREATE TRIGGER loan_product_edit_no_truncate BEFORE TRUNCATE ON loan_product_edit
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
--> statement-breakpoint
CREATE TRIGGER loan_product_edit_field_append_only BEFORE UPDATE OR DELETE ON loan_product_edit_field
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
--> statement-breakpoint
CREATE TRIGGER loan_product_edit_field_no_truncate BEFORE TRUNCATE ON loan_product_edit_field
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
--> statement-breakpoint

ALTER TABLE loan_product_edit ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE loan_product_edit FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON loan_product_edit
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());
--> statement-breakpoint
ALTER TABLE loan_product_edit_field ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE loan_product_edit_field FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON loan_product_edit_field
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());
--> statement-breakpoint

GRANT SELECT ON loan_product_edit, loan_product_edit_field TO somiti_app;
--> statement-breakpoint
GRANT UPDATE (name_en, name_bn, method, charge_label, rate_bp, frequency, min_amount, max_amount,
              max_installments, processing_fee_bp, allocation, late_fine, settlement_rebate_bp, guarantors, active)
  ON loan_product TO somiti_app;
