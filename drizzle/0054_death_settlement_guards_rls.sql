-- Death settlements: final decisions, payee shares total 100%, append-only
-- payees and postings, RLS and grants.
--
-- Runs as somiti_owner. New error code, continuing the SM series:
--   SM023 a death settlement's payee shares don't total 100%, or a payee is
--         added to a settlement that is no longer pending
-- Reuses SM002 (append-only, 0001's forbid_change) and SM020 (already
-- decided, 0011). Approving or rejecting your own request fails on the
-- CHECK constraint death_settlement_checker_not_maker.

CREATE FUNCTION death_settlement_guard_decision() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'death settlement % is already %', OLD.id, OLD.status USING ERRCODE = 'SM020';
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.id <> OLD.id OR NEW.member_id <> OLD.member_id
     OR NEW.date_of_death <> OLD.date_of_death OR NEW.proof_kind <> OLD.proof_kind
     OR NEW.proof_ref IS DISTINCT FROM OLD.proof_ref
     OR NEW.payee_source <> OLD.payee_source OR NEW.heirship_ref IS DISTINCT FROM OLD.heirship_ref
     OR NEW.recover_loans <> OLD.recover_loans OR NEW.note IS DISTINCT FROM OLD.note
     OR NEW.requested_by <> OLD.requested_by OR NEW.created_at <> OLD.created_at
     OR NEW.submit_key <> OLD.submit_key THEN
    RAISE EXCEPTION 'only the decision on death settlement % can change', OLD.id USING ERRCODE = 'SM002';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER death_settlement_guard_decision BEFORE UPDATE ON death_settlement
  FOR EACH ROW EXECUTE FUNCTION death_settlement_guard_decision();
--> statement-breakpoint
CREATE TRIGGER death_settlement_no_delete BEFORE DELETE ON death_settlement
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
--> statement-breakpoint
CREATE TRIGGER death_settlement_no_truncate BEFORE TRUNCATE ON death_settlement
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
--> statement-breakpoint

------------------------------------------------------------------------------
-- Payees are fixed with the request: added only while it is pending, never
-- changed, and their shares total exactly 100% at commit.
------------------------------------------------------------------------------

CREATE FUNCTION death_settlement_payee_guard_insert() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM death_settlement s
                  WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.settlement_id AND s.status = 'pending') THEN
    RAISE EXCEPTION 'death settlement % is not pending; its payees are fixed', NEW.settlement_id USING ERRCODE = 'SM023';
  END IF;
  -- A nominee paid must be one of this member's own.
  IF NEW.nominee_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM nominee n JOIN death_settlement s ON s.tenant_id = n.tenant_id AND s.member_id = n.member_id
        WHERE n.tenant_id = NEW.tenant_id AND n.id = NEW.nominee_id AND s.id = NEW.settlement_id) THEN
    RAISE EXCEPTION 'nominee % is not a nominee of the deceased member', NEW.nominee_id USING ERRCODE = 'SM023';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER death_settlement_payee_guard_insert BEFORE INSERT ON death_settlement_payee
  FOR EACH ROW EXECUTE FUNCTION death_settlement_payee_guard_insert();
--> statement-breakpoint
CREATE FUNCTION death_settlement_payee_check_shares() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
DECLARE
  total bigint;
BEGIN
  SELECT coalesce(sum(share_bp), 0) INTO total
    FROM death_settlement_payee
   WHERE tenant_id = NEW.tenant_id AND settlement_id = NEW.settlement_id;
  IF total <> 10000 THEN
    RAISE EXCEPTION 'payee shares of death settlement % total % basis points, not 10000', NEW.settlement_id, total
      USING ERRCODE = 'SM023';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER death_settlement_payee_shares_total AFTER INSERT ON death_settlement_payee
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION death_settlement_payee_check_shares();
--> statement-breakpoint
-- A settlement always has payees: checked at commit when it is created.
CREATE FUNCTION death_settlement_check_has_payees() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM death_settlement_payee p WHERE p.tenant_id = NEW.tenant_id AND p.settlement_id = NEW.id) THEN
    RAISE EXCEPTION 'death settlement % has no payees', NEW.id USING ERRCODE = 'SM023';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER death_settlement_has_payees AFTER INSERT ON death_settlement
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION death_settlement_check_has_payees();
--> statement-breakpoint
CREATE TRIGGER death_settlement_payee_append_only BEFORE UPDATE OR DELETE ON death_settlement_payee
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
--> statement-breakpoint
CREATE TRIGGER death_settlement_payee_no_truncate BEFORE TRUNCATE ON death_settlement_payee
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
--> statement-breakpoint

------------------------------------------------------------------------------
-- Postings are recorded only for an approved settlement, and never change.
-- (Approval marks the settlement approved before it posts.)
------------------------------------------------------------------------------

CREATE FUNCTION death_settlement_entry_guard_insert() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM death_settlement s
                  WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.settlement_id AND s.status = 'approved') THEN
    RAISE EXCEPTION 'death settlement % is not approved', NEW.settlement_id USING ERRCODE = 'SM023';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER death_settlement_entry_guard_insert BEFORE INSERT ON death_settlement_entry
  FOR EACH ROW EXECUTE FUNCTION death_settlement_entry_guard_insert();
--> statement-breakpoint
CREATE TRIGGER death_settlement_entry_append_only BEFORE UPDATE OR DELETE ON death_settlement_entry
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
--> statement-breakpoint
CREATE TRIGGER death_settlement_entry_no_truncate BEFORE TRUNCATE ON death_settlement_entry
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
--> statement-breakpoint

ALTER TABLE death_settlement_payee ALTER COLUMN name_bn TYPE text COLLATE "bn-x-icu";
--> statement-breakpoint

ALTER TABLE death_settlement ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE death_settlement FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON death_settlement
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());
--> statement-breakpoint
ALTER TABLE death_settlement_payee ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE death_settlement_payee FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON death_settlement_payee
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());
--> statement-breakpoint
ALTER TABLE death_settlement_entry ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE death_settlement_entry FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON death_settlement_entry
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());
--> statement-breakpoint

GRANT SELECT, INSERT ON death_settlement, death_settlement_payee, death_settlement_entry TO somiti_app;
--> statement-breakpoint
GRANT UPDATE (status, decided_by, decided_at, decision_note, share_amount, savings_amount, loan_recovered, paid_out, loan_left_owing, settled_on)
  ON death_settlement TO somiti_app;
--> statement-breakpoint

------------------------------------------------------------------------------
-- "transfer" (no cash moved) is only for what a death settlement posts:
-- a share refund, a savings withdrawal and a loan repayment. Everywhere
-- money really changes hands it stays cash, bank or wallet. Enums are
-- compared as text: a fresh database runs every migration in one
-- transaction, where a value added earlier in it can't be used yet.
------------------------------------------------------------------------------

ALTER TABLE member_exit ADD CONSTRAINT member_exit_payment_not_transfer CHECK (payment_method::text <> 'transfer');
--> statement-breakpoint
ALTER TABLE savings_withdrawal ADD CONSTRAINT savings_withdrawal_payment_not_transfer CHECK (payment_method::text <> 'transfer');
--> statement-breakpoint
ALTER TABLE loan ADD CONSTRAINT loan_payment_not_transfer CHECK (payment_method::text <> 'transfer');
--> statement-breakpoint
ALTER TABLE savings_transaction ADD CONSTRAINT savings_transaction_transfer_is_withdrawal
  CHECK (payment_method::text <> 'transfer' OR (kind::text = 'withdrawal' AND channel::text = 'office'));
--> statement-breakpoint
ALTER TABLE share_transaction ADD CONSTRAINT share_transaction_transfer_is_refund
  CHECK (payment_method::text <> 'transfer' OR kind::text = 'refund');
--> statement-breakpoint
ALTER TABLE loan_repayment ADD CONSTRAINT loan_repayment_transfer_no_fine
  CHECK (payment_method::text <> 'transfer' OR (fine = 0 AND channel::text = 'office'));
