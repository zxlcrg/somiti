-- Member profile edits: every change is recorded by the database itself,
-- with who, when, why and the old and new value of each field.
--
-- Runs as somiti_owner. Reuses SM002 (append-only, 0001's forbid_change).
-- SM022 is a profile change made without saying who made it.
--
-- How an edit works: the app sets app.user_id (and optionally app.edit_reason
-- and app.device) for its transaction, then updates member. The BEFORE
-- trigger bumps member.revision; the AFTER trigger writes member_edit and one
-- member_edit_field row per changed column. The app has SELECT only on the
-- history tables, so the history can't be forged or skipped, and an UPDATE
-- that names no actor fails instead of leaving an unexplained change.
--
-- The app is the sign-in boundary: it names the signed-in user as the actor,
-- and the foreign key keeps that a user of the same somiti. Maintenance
-- updates (a data fix, a phone format backfill) must do the same: set
-- app.user_id to a real admin user and app.edit_reason to what the fix was,
-- so the fix shows in the history like any other change.
--
-- Tracked profile columns, kept in step with 0005's UPDATE grant (minus
-- status, nid_cipher and nid_last4, which travel with nid_hash):
--   name_en, name_bn, guardian_relation, guardian_name_en, guardian_name_bn,
--   phone, nid_hash, date_of_birth, address, comm_locale, branch_id
-- tests/member-edits.test.ts fails if a newly granted column is not tracked.

CREATE FUNCTION member_guard_update() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
DECLARE
  actor text := nullif(current_setting('app.user_id', true), '');
BEGIN
  -- The admission record never changes (the app has no grant on these; this stops the owner too).
  IF NEW.id <> OLD.id OR NEW.tenant_id <> OLD.tenant_id OR NEW.member_no <> OLD.member_no
     OR NEW.admission_date <> OLD.admission_date OR NEW.created_by <> OLD.created_by
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'the admission record of member % cannot change', OLD.id USING ERRCODE = 'SM002';
  END IF;

  IF NEW.name_en IS DISTINCT FROM OLD.name_en OR NEW.name_bn IS DISTINCT FROM OLD.name_bn
     OR NEW.guardian_relation IS DISTINCT FROM OLD.guardian_relation
     OR NEW.guardian_name_en IS DISTINCT FROM OLD.guardian_name_en
     OR NEW.guardian_name_bn IS DISTINCT FROM OLD.guardian_name_bn
     OR NEW.phone IS DISTINCT FROM OLD.phone OR NEW.nid_hash IS DISTINCT FROM OLD.nid_hash
     OR NEW.date_of_birth IS DISTINCT FROM OLD.date_of_birth OR NEW.address IS DISTINCT FROM OLD.address
     OR NEW.comm_locale IS DISTINCT FROM OLD.comm_locale OR NEW.branch_id IS DISTINCT FROM OLD.branch_id THEN
    IF actor IS NULL OR actor !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'a change to member % must name who made it (app.user_id)', OLD.id USING ERRCODE = 'SM022';
    END IF;
    NEW.revision := OLD.revision + 1;
  ELSE
    -- Status changes (exit, death) keep the revision; their own tables record them.
    NEW.revision := OLD.revision;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER member_guard_update BEFORE UPDATE ON member
  FOR EACH ROW EXECUTE FUNCTION member_guard_update();
--> statement-breakpoint

-- A new member always starts at revision 0, whatever the INSERT says.
CREATE FUNCTION member_start_revision() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  NEW.revision := 0;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER member_start_revision BEFORE INSERT ON member
  FOR EACH ROW EXECUTE FUNCTION member_start_revision();
--> statement-breakpoint

-- SECURITY DEFINER so it can write the history tables the app may only read.
-- Still bound by the tenant_isolation policies (RLS is forced for the owner).
CREATE FUNCTION member_record_edit() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
DECLARE
  edit uuid;
BEGIN
  INSERT INTO member_edit (tenant_id, member_id, revision, reason, changed_by, device)
  VALUES (
    NEW.tenant_id, NEW.id, NEW.revision,
    nullif(btrim(current_setting('app.edit_reason', true)), ''),
    current_setting('app.user_id', true)::uuid,
    left(nullif(current_setting('app.device', true), ''), 200)
  )
  RETURNING id INTO edit;

  INSERT INTO member_edit_field (tenant_id, edit_id, field, old_value, new_value)
  SELECT NEW.tenant_id, edit, f.field, f.old_value, f.new_value
    FROM (VALUES
      ('name_en', OLD.name_en, NEW.name_en),
      ('name_bn', OLD.name_bn::text, NEW.name_bn::text),
      ('guardian_relation', OLD.guardian_relation::text, NEW.guardian_relation::text),
      ('guardian_name_en', OLD.guardian_name_en, NEW.guardian_name_en),
      ('guardian_name_bn', OLD.guardian_name_bn::text, NEW.guardian_name_bn::text),
      ('phone', OLD.phone, NEW.phone),
      -- to_char, not ::text, so the stored dates are ISO whatever the session's DateStyle.
      ('date_of_birth', to_char(OLD.date_of_birth, 'YYYY-MM-DD'), to_char(NEW.date_of_birth, 'YYYY-MM-DD')),
      ('address', OLD.address, NEW.address),
      ('comm_locale', OLD.comm_locale::text, NEW.comm_locale::text),
      ('branch_id', OLD.branch_id::text, NEW.branch_id::text)
    ) AS f(field, old_value, new_value)
   WHERE f.old_value IS DISTINCT FROM f.new_value;

  -- The NID itself never enters the history: only its masked last four digits.
  -- A replacement with the same last four still shows as a change.
  IF NEW.nid_hash IS DISTINCT FROM OLD.nid_hash THEN
    INSERT INTO member_edit_field (tenant_id, edit_id, field, old_value, new_value)
    VALUES (
      NEW.tenant_id, edit, 'nid',
      CASE WHEN OLD.nid_last4 IS NULL THEN NULL ELSE '•••• ' || OLD.nid_last4 END,
      CASE WHEN NEW.nid_last4 IS NULL THEN NULL ELSE '•••• ' || NEW.nid_last4 END
    );
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER member_record_edit AFTER UPDATE ON member
  FOR EACH ROW WHEN (NEW.revision <> OLD.revision) EXECUTE FUNCTION member_record_edit();
--> statement-breakpoint
REVOKE ALL ON FUNCTION member_record_edit() FROM PUBLIC;
--> statement-breakpoint

CREATE TRIGGER member_edit_append_only BEFORE UPDATE OR DELETE ON member_edit
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
--> statement-breakpoint
CREATE TRIGGER member_edit_no_truncate BEFORE TRUNCATE ON member_edit
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
--> statement-breakpoint
CREATE TRIGGER member_edit_field_append_only BEFORE UPDATE OR DELETE ON member_edit_field
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
--> statement-breakpoint
CREATE TRIGGER member_edit_field_no_truncate BEFORE TRUNCATE ON member_edit_field
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
--> statement-breakpoint

ALTER TABLE member_edit ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE member_edit FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON member_edit
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());
--> statement-breakpoint
ALTER TABLE member_edit_field ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE member_edit_field FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON member_edit_field
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());
--> statement-breakpoint

GRANT SELECT ON member_edit, member_edit_field TO somiti_app;
