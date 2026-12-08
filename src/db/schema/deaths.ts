import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { journalEntry, voucherStatusEnum } from "./ledger";
import { loan } from "./loans";
import { member, nominee, nomineeRelationEnum } from "./members";
import { savingsAccount } from "./savings";
import { paymentMethodEnum } from "./shares";
import { appUser, tenant } from "./tenancy";

/** What proves the death: a registered death certificate, or a UP/ward certificate. */
export const deathProofEnum = pgEnum("death_proof", ["death_certificate", "local_certificate", "hospital", "other"]);
/** Who is paid: the member's nominees, or legal heirs named in a heirship (warish) certificate. */
export const deathPayeeSourceEnum = pgEnum("death_payee_source", ["nominees", "heirs"]);
/** What one posting of an approved settlement did. */
export const deathEntryKindEnum = pgEnum("death_entry_kind", ["shares", "savings", "loan", "payee"]);

/**
 * Settling the account of a member who has died (architecture doc, "exit
 * and death settlement"). One officer records the death and who is to be
 * paid; a different officer approves, and only approval posts anything.
 *
 * Approval moves the member's share capital and every savings balance to
 * 2400 Payable to deceased members' nominees, recovers what the member
 * still owes on loans from that (when the request says so), and pays the
 * rest out to the payees by their shares. Amounts are worked out at
 * approval, since money may come in between; each posting is kept in
 * death_settlement_entry. The member becomes deceased.
 *
 * Rows are never deleted, and only the decision changes (drizzle/0054).
 * At most one request per member is pending, and at most one is approved.
 */
export const deathSettlement = pgTable(
  "death_settlement",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenant.id),
    memberId: uuid("member_id").notNull(),
    dateOfDeath: date("date_of_death", { mode: "string" }).notNull(),
    proofKind: deathProofEnum("proof_kind").notNull(),
    /** Certificate or registration number, as written on the paper. */
    proofRef: text("proof_ref"),
    payeeSource: deathPayeeSourceEnum("payee_source").notNull(),
    /** Heirship (warish) or succession certificate number; required when paying heirs. */
    heirshipRef: text("heirship_ref"),
    /** Recover running loans from the estate before paying out. */
    recoverLoans: boolean("recover_loans").notNull().default(true),
    note: text("note"),
    status: voucherStatusEnum("status").notNull().default("pending"),
    requestedBy: uuid("requested_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** Client-generated, so a double-clicked submit makes one request. */
    submitKey: text("submit_key").notNull(),
    decidedBy: uuid("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    /** Why it was rejected (required) or cancelled. */
    decisionNote: text("decision_note"),
    /** What approval found and did, in paisa: shares and savings in, loans recovered, paid to payees. */
    shareAmount: bigint("share_amount", { mode: "bigint" }),
    savingsAmount: bigint("savings_amount", { mode: "bigint" }),
    loanRecovered: bigint("loan_recovered", { mode: "bigint" }),
    paidOut: bigint("paid_out", { mode: "bigint" }),
    /** What would still settle the member's loans afterwards, for the guarantors or a write-off. */
    loanLeftOwing: bigint("loan_left_owing", { mode: "bigint" }),
    /** Business date the postings carry. */
    settledOn: date("settled_on", { mode: "string" }),
  },
  (t) => [
    unique("death_settlement_tenant_id").on(t.tenantId, t.id),
    unique("death_settlement_submit_key").on(t.tenantId, t.submitKey),
    uniqueIndex("death_settlement_one_pending")
      .on(t.tenantId, t.memberId)
      .where(sql`${t.status} = 'pending'`),
    uniqueIndex("death_settlement_one_approved")
      .on(t.tenantId, t.memberId)
      .where(sql`${t.status} = 'approved'`),
    index("death_settlement_status").on(t.tenantId, t.status, t.createdAt),
    foreignKey({ name: "death_settlement_member_fk", columns: [t.tenantId, t.memberId], foreignColumns: [member.tenantId, member.id] }),
    foreignKey({ name: "death_settlement_requested_by_fk", columns: [t.tenantId, t.requestedBy], foreignColumns: [appUser.tenantId, appUser.id] }),
    foreignKey({ name: "death_settlement_decided_by_fk", columns: [t.tenantId, t.decidedBy], foreignColumns: [appUser.tenantId, appUser.id] }),
    check("death_settlement_proof_ref", sql`${t.proofRef} IS NULL OR length(trim(${t.proofRef})) BETWEEN 1 AND 64`),
    check(
      "death_settlement_heirship_ref",
      sql`(${t.payeeSource} = 'heirs') = (${t.heirshipRef} IS NOT NULL) AND (${t.heirshipRef} IS NULL OR length(trim(${t.heirshipRef})) BETWEEN 1 AND 64)`,
    ),
    check("death_settlement_note", sql`${t.note} IS NULL OR length(${t.note}) <= 1000`),
    check(
      "death_settlement_decision_complete",
      sql`(${t.status} = 'pending') = (${t.decidedBy} IS NULL) AND (${t.decidedBy} IS NULL) = (${t.decidedAt} IS NULL)`,
    ),
    check(
      "death_settlement_approved_amounts",
      sql`(${t.status} = 'approved') = (${t.settledOn} IS NOT NULL)
          AND (${t.settledOn} IS NULL) = (${t.shareAmount} IS NULL)
          AND (${t.settledOn} IS NULL) = (${t.savingsAmount} IS NULL)
          AND (${t.settledOn} IS NULL) = (${t.loanRecovered} IS NULL)
          AND (${t.settledOn} IS NULL) = (${t.paidOut} IS NULL)
          AND (${t.settledOn} IS NULL) = (${t.loanLeftOwing} IS NULL)`,
    ),
    check(
      "death_settlement_amounts",
      sql`${t.settledOn} IS NULL OR (${t.shareAmount} >= 0 AND ${t.savingsAmount} >= 0 AND ${t.loanRecovered} >= 0 AND ${t.paidOut} >= 0 AND ${t.loanLeftOwing} >= 0
          AND ${t.shareAmount} + ${t.savingsAmount} = ${t.loanRecovered} + ${t.paidOut})`,
    ),
    check("death_settlement_death_not_after_settled", sql`${t.settledOn} IS NULL OR ${t.dateOfDeath} <= ${t.settledOn}`),
    check("death_settlement_rejected_has_note", sql`${t.status} <> 'rejected' OR length(trim(coalesce(${t.decisionNote}, ''))) > 0`),
    // Maker-checker: a different user, not just a different role.
    check("death_settlement_checker_not_maker", sql`${t.status} NOT IN ('approved', 'rejected') OR ${t.decidedBy} <> ${t.requestedBy}`),
    check("death_settlement_cancelled_by_maker", sql`${t.status} <> 'cancelled' OR ${t.decidedBy} = ${t.requestedBy}`),
  ],
);

/**
 * Who the settlement pays, fixed when it is requested: a copy of the
 * nominee set (with nominee_id) or the heirs on the heirship certificate.
 * Shares total 100% (checked at commit, drizzle/0054). A minor is paid
 * through their guardian, whose name is kept here. Append-only.
 */
export const deathSettlementPayee = pgTable(
  "death_settlement_payee",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenant.id),
    settlementId: uuid("settlement_id").notNull(),
    /** Order shown on screen and used to place the rounding paisa. */
    position: integer("position").notNull(),
    nomineeId: uuid("nominee_id"),
    nameEn: text("name_en"),
    nameBn: text("name_bn"),
    relation: nomineeRelationEnum("relation").notNull(),
    phone: text("phone"),
    /** As on the nominee record or the heirship paper; tells later when a minor comes of age. */
    dateOfBirth: date("date_of_birth", { mode: "string" }),
    /** Under 18 on the day of the request; then the guardian receives the money. */
    minor: boolean("minor").notNull().default(false),
    guardianNameEn: text("guardian_name_en"),
    guardianNameBn: text("guardian_name_bn"),
    /** Basis points: 10000 = 100%. */
    shareBp: integer("share_bp").notNull(),
    paymentMethod: paymentMethodEnum("payment_method").notNull(),
    /** Bank account or bKash/Nagad number the payee's share goes to. */
    paymentRef: text("payment_ref"),
  },
  (t) => [
    unique("death_settlement_payee_tenant_id").on(t.tenantId, t.id),
    unique("death_settlement_payee_position").on(t.tenantId, t.settlementId, t.position),
    foreignKey({
      name: "death_settlement_payee_settlement_fk",
      columns: [t.tenantId, t.settlementId],
      foreignColumns: [deathSettlement.tenantId, deathSettlement.id],
    }),
    foreignKey({ name: "death_settlement_payee_nominee_fk", columns: [t.tenantId, t.nomineeId], foreignColumns: [nominee.tenantId, nominee.id] }),
    check("death_settlement_payee_name", sql`${t.nameEn} IS NOT NULL OR ${t.nameBn} IS NOT NULL`),
    check("death_settlement_payee_share", sql`${t.shareBp} > 0 AND ${t.shareBp} <= 10000`),
    check("death_settlement_payee_position_range", sql`${t.position} BETWEEN 1 AND 20`),
    check(
      "death_settlement_payee_guardian",
      sql`NOT ${t.minor} OR ${t.guardianNameEn} IS NOT NULL OR ${t.guardianNameBn} IS NOT NULL`,
    ),
    check("death_settlement_payee_method", sql`${t.paymentMethod} IN ('cash', 'bank', 'mobile_wallet')`),
    check("death_settlement_payee_wallet_ref", sql`${t.paymentMethod} <> 'mobile_wallet' OR length(trim(${t.paymentRef})) > 0`),
    check("death_settlement_payee_ref_length", sql`${t.paymentRef} IS NULL OR length(${t.paymentRef}) <= 64`),
  ],
);

/**
 * The entries an approved settlement posted, each with what it was for:
 * shares and each savings account moved to the payable account, each loan
 * recovered from it, and each payee paid from it. Append-only.
 */
export const deathSettlementEntry = pgTable(
  "death_settlement_entry",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenant.id),
    settlementId: uuid("settlement_id").notNull(),
    kind: deathEntryKindEnum("kind").notNull(),
    savingsAccountId: uuid("savings_account_id"),
    loanId: uuid("loan_id"),
    payeeId: uuid("payee_id"),
    amount: bigint("amount", { mode: "bigint" }).notNull(),
    journalEntryId: uuid("journal_entry_id").notNull(),
  },
  (t) => [
    unique("death_settlement_entry_journal").on(t.tenantId, t.journalEntryId),
    index("death_settlement_entry_settlement").on(t.tenantId, t.settlementId),
    foreignKey({
      name: "death_settlement_entry_settlement_fk",
      columns: [t.tenantId, t.settlementId],
      foreignColumns: [deathSettlement.tenantId, deathSettlement.id],
    }),
    foreignKey({
      name: "death_settlement_entry_account_fk",
      columns: [t.tenantId, t.savingsAccountId],
      foreignColumns: [savingsAccount.tenantId, savingsAccount.id],
    }),
    foreignKey({ name: "death_settlement_entry_loan_fk", columns: [t.tenantId, t.loanId], foreignColumns: [loan.tenantId, loan.id] }),
    foreignKey({
      name: "death_settlement_entry_payee_fk",
      columns: [t.tenantId, t.payeeId],
      foreignColumns: [deathSettlementPayee.tenantId, deathSettlementPayee.id],
    }),
    foreignKey({
      name: "death_settlement_entry_journal_fk",
      columns: [t.tenantId, t.journalEntryId],
      foreignColumns: [journalEntry.tenantId, journalEntry.id],
    }),
    check("death_settlement_entry_amount", sql`${t.amount} > 0`),
    check(
      "death_settlement_entry_target",
      sql`(${t.kind} = 'savings') = (${t.savingsAccountId} IS NOT NULL)
          AND (${t.kind} = 'loan') = (${t.loanId} IS NOT NULL)
          AND (${t.kind} = 'payee') = (${t.payeeId} IS NOT NULL)`,
    ),
  ],
);
