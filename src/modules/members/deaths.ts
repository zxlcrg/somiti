import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { TenantTx } from "@/db/client";
import {
  deathSettlement,
  deathSettlementEntry,
  deathSettlementPayee,
  loan,
  loanWriteOff,
  member,
  memberExit,
  nominee,
  savingsAccount,
  savingsTransaction,
  savingsWithdrawal,
  shareTransaction,
  tenant,
} from "@/db/schema";
import { toLatinDigits } from "@/lib/digits";
import { normalizeBdPhone } from "@/lib/phone";
import { parseSharePercent, splitByShares } from "@/lib/shares";
import { recordAudit } from "@/modules/audit/log";
import { accountIdsByKey, ensureChartAccount, postEntry } from "@/modules/ledger";
import { estateRecoveryQuote, lockLoansOf, recoverFromEstate, runningLoansOf, type EstateRecovery } from "@/modules/loans";
import { memberAccounts } from "@/modules/savings";
import { ADULT_AGE, MAX_NOMINEES, NOMINEE_RELATIONS, type NomineeRelation } from "./nominees";
import { shareHolding } from "./shares";

/*
 * Settling the account of a member who has died (architecture doc: "exit
 * and death settlement"). Like an exit it pays money out, so it takes two
 * officers: one records the death and who is to be paid, a different one
 * approves, and only approval posts anything.
 *
 * Approval, in one transaction:
 *   1. moves the share capital (Dr Share capital) and each savings balance
 *      (Dr Member savings) to 2400 Payable to deceased members' nominees,
 *      as the last share and passbook lines, method "transfer";
 *   2. if the request says so, recovers each running loan from that, oldest
 *      first (loans/estate.ts): closed at its early-settlement figure when
 *      the estate covers it, otherwise paid down (what is due, then the
 *      principal) and left for the guarantors to settle;
 *   3. pays what is left to the payees by their shares (Dr the payable
 *      account, Cr cash, bank or wallet), one voucher each;
 *   4. closes the savings accounts and marks the member deceased.
 * The payable account is back to zero afterwards; it exists so each step is
 * its own truthful voucher, and so a share can later be held for a payee who
 * hasn't come yet.
 *
 * A loan owed beyond what the estate covers stays running, for the
 * guarantors to repay or for a write-off. Guarantees the member gave for
 * other people's loans are shown so those loans can be looked at; death
 * doesn't wait for them.
 */

export { splitByShares };

export const MAX_DEATH_NOTE = 1000;
export const MAX_REF = 64;
export const DEATH_PROOFS = ["death_certificate", "local_certificate", "hospital", "other"] as const;
export type DeathProof = (typeof DEATH_PROOFS)[number];
export const PAYEE_SOURCES = ["nominees", "heirs"] as const;
export type PayeeSource = (typeof PAYEE_SOURCES)[number];
const PAY_METHODS = ["cash", "bank", "mobile_wallet"] as const;
type PayMethod = (typeof PAY_METHODS)[number];
const ACCOUNT_FOR: Record<PayMethod, "cash_in_hand" | "bank" | "mobile_wallet"> = {
  cash: "cash_in_hand",
  bank: "bank",
  mobile_wallet: "mobile_wallet",
};

export type DeathStatus = "pending" | "approved" | "rejected" | "cancelled";

// ---------- What it would come to ----------

export interface DeathPlanLoan {
  loanId: string;
  loanNo: number;
  productCode: string;
  /** Still owed in full today. */
  owed: bigint;
  /** What closes it today, with the product's early-settlement rebate. */
  payoff: bigint;
  /** Taken from the estate (0 when loans aren't recovered or nothing is left). */
  recovered: bigint;
  /** Owed afterwards, for the guarantors or a write-off. */
  leftOwing: bigint;
}

export interface DeathPlan {
  shares: { count: number; amount: bigint };
  savings: { accountId: string; accountNo: number; productCode: string; balance: bigint }[];
  savingsTotal: bigint;
  /** Shares plus savings. */
  gross: bigint;
  loans: DeathPlanLoan[];
  recovered: bigint;
  /** What the payees share. */
  net: bigint;
}

async function businessDate({ tx, tenantId }: TenantTx): Promise<string> {
  const [row] = await tx.select({ d: tenant.businessDate }).from(tenant).where(eq(tenant.id, tenantId));
  return row!.d;
}

/** What settling would come to today, with or without recovering loans. */
export async function deathPlan(ctx: TenantTx, memberId: string, recoverLoans: boolean): Promise<DeathPlan & { recoveries: EstateRecovery[] }> {
  const holding = await shareHolding(ctx, memberId);
  const accounts = (await memberAccounts(ctx, memberId)).filter((a) => a.status === "active");
  const savings = accounts.map((a) => ({ accountId: a.id, accountNo: a.accountNo, productCode: a.productCode, balance: a.balance }));
  const savingsTotal = savings.reduce((s, a) => s + (a.balance > 0n ? a.balance : 0n), 0n);
  const shareAmount = holding.amount > 0n ? holding.amount : 0n;
  const gross = shareAmount + savingsTotal;

  const loans: DeathPlanLoan[] = [];
  const recoveries: EstateRecovery[] = [];
  let available = gross;
  for (const l of await runningLoansOf(ctx, memberId)) {
    const r = recoverLoans ? await estateRecoveryQuote(ctx, l.loanId, available) : null;
    if (r) {
      recoveries.push(r);
      available -= r.amount;
    }
    loans.push({
      loanId: l.loanId,
      loanNo: l.loanNo,
      productCode: l.productCode,
      owed: l.owed,
      payoff: l.payoff,
      recovered: r?.amount ?? 0n,
      leftOwing: r ? r.leftOwing : l.payoff,
    });
  }
  const recovered = gross - available;
  return { shares: { count: holding.shares, amount: shareAmount }, savings, savingsTotal, gross, loans, recovered, net: available, recoveries };
}

export type DeathBlocker =
  | "not_active"
  | "pending_withdrawal"
  | "pending_exit"
  | "loan_not_disbursed"
  | "pending_write_off"
  | "pending_correction"
  | "negative_balance";

/** What has to be sorted out before a death settlement can go through. */
export async function deathBlockers(ctx: TenantTx, memberId: string): Promise<DeathBlocker[]> {
  const { tx, tenantId } = ctx;
  const blockers: DeathBlocker[] = [];
  const [m] = await tx.select({ status: member.status }).from(member).where(and(eq(member.tenantId, tenantId), eq(member.id, memberId)));
  if (m?.status !== "active") blockers.push("not_active");
  const [pending] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(savingsWithdrawal)
    .innerJoin(savingsAccount, and(eq(savingsAccount.tenantId, savingsWithdrawal.tenantId), eq(savingsAccount.id, savingsWithdrawal.accountId)))
    .where(and(eq(savingsWithdrawal.tenantId, tenantId), eq(savingsAccount.memberId, memberId), eq(savingsWithdrawal.status, "pending")));
  if ((pending?.n ?? 0) > 0) blockers.push("pending_withdrawal");
  const [exit] = await tx
    .select({ id: memberExit.id })
    .from(memberExit)
    .where(and(eq(memberExit.tenantId, tenantId), eq(memberExit.memberId, memberId), eq(memberExit.status, "pending")));
  if (exit) blockers.push("pending_exit");
  const [waiting] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(loan)
    .where(and(eq(loan.tenantId, tenantId), eq(loan.memberId, memberId), inArray(loan.status, ["applied", "approved"])));
  if ((waiting?.n ?? 0) > 0) blockers.push("loan_not_disbursed");
  const [writeOff] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(loanWriteOff)
    .innerJoin(loan, and(eq(loan.tenantId, loanWriteOff.tenantId), eq(loan.id, loanWriteOff.loanId)))
    .where(and(eq(loanWriteOff.tenantId, tenantId), eq(loan.memberId, memberId), eq(loanWriteOff.status, "pending")));
  if ((writeOff?.n ?? 0) > 0) blockers.push("pending_write_off");
  // A correction waiting on one of the member's entries would be paid out, then could never be decided.
  const corrections = await tx.execute<{ n: number }>(sql`
    select count(*)::int as n from entry_correction c
     where c.tenant_id = ${tenantId} and c.status = 'pending'
       and exists (select 1 from journal_line jl where jl.tenant_id = c.tenant_id and jl.entry_id = c.entry_id and jl.member_id = ${memberId})`);
  if ((corrections.rows[0]?.n ?? 0) > 0) blockers.push("pending_correction");
  const accounts = await memberAccounts(ctx, memberId);
  if (accounts.some((a) => a.status === "active" && a.balance < 0n)) blockers.push("negative_balance");
  return blockers;
}

// ---------- Requesting ----------

export interface DeathPayeeInput {
  /** With payee source "nominees": the nominee this row pays. */
  nomineeId?: string;
  /** With "heirs": the heir's name in either script. */
  name?: string;
  relation?: string;
  phone?: string;
  /** Percent, e.g. "50" or "৩৩.৩৪". Heirs only; a nominee's share is the one on record. */
  share?: string;
  /** Heirs: under 18. Nominees: worked out from the date of birth on record. */
  minor?: boolean;
  /** Who receives a minor's money. */
  guardianName?: string;
  method?: string;
  paymentRef?: string;
}

export interface DeathRequestInput {
  memberId: string;
  dateOfDeath: string;
  proofKind: string;
  proofRef?: string;
  payeeSource: string;
  heirshipRef?: string;
  recoverLoans: boolean;
  note?: string;
  payees: DeathPayeeInput[];
  /** Generated once per form, so a double submit makes one request. */
  submitKey: string;
}

export type DeathFieldError =
  | "date_required"
  | "invalid_date"
  | "future_date"
  | "before_admission"
  | "invalid_proof"
  | "ref_too_long"
  | "invalid_source"
  | "heirship_required"
  | "note_too_long";

export type DeathPayeeError =
  | "name_required"
  | "name_too_long"
  | "invalid_relation"
  | "invalid_phone"
  | "invalid_share"
  | "guardian_required"
  | "invalid_method"
  | "ref_required"
  | "ref_too_long";

export type DeathFormError =
  | "not_found"
  | "already_pending"
  | "already_settled"
  | "no_nominees"
  | "nominees_changed"
  | "no_payees"
  | "too_many_payees"
  | "shares_total"
  | DeathBlocker;

type DeathFields = "dateOfDeath" | "proofKind" | "proofRef" | "payeeSource" | "heirshipRef" | "note";

export type DeathRequestResult =
  | { ok: true; settlementId: string; replayed: boolean }
  | {
      ok: false;
      errors: Partial<Record<DeathFields, DeathFieldError>> & { form?: DeathFormError };
      payees?: Record<number, Partial<Record<keyof DeathPayeeInput, DeathPayeeError>>>;
      blockers?: DeathBlocker[];
      /** Shares as typed, in basis points, when form is shares_total. */
      totalBp?: number;
    };

function ageOn(birth: string, on: string): number {
  const [by, bm, bd] = birth.split("-").map(Number) as [number, number, number];
  const [oy, om, od] = on.split("-").map(Number) as [number, number, number];
  return oy - by - (om < bm || (om === bm && od < bd) ? 1 : 0);
}

const BANGLA = /[ঀ-৿]/;
const clean = (v: string | undefined) => v?.trim() || null;

async function lockMember({ tx, tenantId }: TenantTx, memberId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(memberId)) return undefined;
  const [row] = await tx
    .select({ id: member.id, status: member.status, admissionDate: member.admissionDate, memberNo: member.memberNo, branchId: member.branchId })
    .from(member)
    .where(and(eq(member.tenantId, tenantId), eq(member.id, memberId)))
    .for("update");
  return row;
}

export async function requestDeathSettlement(
  ctx: TenantTx,
  input: DeathRequestInput,
  actor: { userId: string; device?: string },
): Promise<DeathRequestResult> {
  const { tx, tenantId } = ctx;
  if (!input.submitKey?.trim()) return { ok: false, errors: { form: "not_found" } };
  const [earlier] = await tx
    .select({ id: deathSettlement.id, memberId: deathSettlement.memberId })
    .from(deathSettlement)
    .where(and(eq(deathSettlement.tenantId, tenantId), eq(deathSettlement.submitKey, input.submitKey)));
  if (earlier?.memberId === input.memberId) return { ok: true, settlementId: earlier.id, replayed: true };

  const m = await lockMember(ctx, input.memberId);
  if (!m) return { ok: false, errors: { form: "not_found" } };
  const today = await businessDate(ctx);

  const errors: Partial<Record<DeathFields, DeathFieldError>> & { form?: DeathFormError } = {};
  const date = toLatinDigits(input.dateOfDeath?.trim() ?? "");
  if (!date) errors.dateOfDeath = "date_required";
  else if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) errors.dateOfDeath = "invalid_date";
  else if (date > today) errors.dateOfDeath = "future_date";
  else if (date < m.admissionDate) errors.dateOfDeath = "before_admission";
  const proofKind = DEATH_PROOFS.find((p) => p === input.proofKind);
  if (!proofKind) errors.proofKind = "invalid_proof";
  const proofRef = clean(input.proofRef);
  if (proofRef && proofRef.length > MAX_REF) errors.proofRef = "ref_too_long";
  const source = PAYEE_SOURCES.find((s) => s === input.payeeSource);
  if (!source) errors.payeeSource = "invalid_source";
  const heirshipRef = source === "heirs" ? clean(input.heirshipRef) : null;
  if (source === "heirs" && !heirshipRef) errors.heirshipRef = "heirship_required";
  if (heirshipRef && heirshipRef.length > MAX_REF) errors.heirshipRef = "ref_too_long";
  const note = clean(input.note);
  if (note && note.length > MAX_DEATH_NOTE) errors.note = "note_too_long";

  // Payees.
  const payeeErrors: Record<number, Partial<Record<keyof DeathPayeeInput, DeathPayeeError>>> = {};
  const prepared: Omit<typeof deathSettlementPayee.$inferInsert, "tenantId" | "settlementId">[] = [];
  let totalBp = 0;
  if (input.payees.length > MAX_NOMINEES) errors.form = "too_many_payees";
  else if (source === "nominees") {
    const current = await tx
      .select()
      .from(nominee)
      .where(and(eq(nominee.tenantId, tenantId), eq(nominee.memberId, m.id), isNull(nominee.removedAt)))
      .orderBy(desc(nominee.shareBp), asc(nominee.createdAt));
    const given = new Set(input.payees.map((p) => p.nomineeId));
    if (current.length === 0) errors.form = "no_nominees";
    else if (given.size !== current.length || input.payees.length !== current.length || current.some((n) => !given.has(n.id))) {
      errors.form = "nominees_changed";
    } else {
      current.forEach((n, i) => {
        const p = input.payees.find((x) => x.nomineeId === n.id)!;
        const e: Partial<Record<keyof DeathPayeeInput, DeathPayeeError>> = {};
        const minor = n.dateOfBirth !== null && ageOn(n.dateOfBirth, today) < ADULT_AGE;
        const typedGuardian = clean(p.guardianName);
        const guardianEn = typedGuardian ? (BANGLA.test(typedGuardian) ? null : typedGuardian) : n.minorGuardianNameEn;
        const guardianBn = typedGuardian ? (BANGLA.test(typedGuardian) ? typedGuardian : null) : n.minorGuardianNameBn;
        if (typedGuardian && typedGuardian.length > 120) e.guardianName = "name_too_long";
        if (minor && !guardianEn && !guardianBn) e.guardianName = "guardian_required";
        const pay = payment(p, e);
        if (Object.keys(e).length) payeeErrors[i] = e;
        else
          prepared.push({
            position: i + 1,
            nomineeId: n.id,
            nameEn: n.nameEn,
            nameBn: n.nameBn,
            relation: n.relation,
            phone: n.phone,
            dateOfBirth: n.dateOfBirth,
            minor,
            guardianNameEn: minor ? guardianEn : null,
            guardianNameBn: minor ? guardianBn : null,
            shareBp: n.shareBp,
            ...pay!,
          });
        totalBp += n.shareBp;
      });
    }
  } else if (source === "heirs") {
    if (input.payees.length === 0) errors.form = "no_payees";
    input.payees.forEach((p, i) => {
      const e: Partial<Record<keyof DeathPayeeInput, DeathPayeeError>> = {};
      const name = clean(p.name);
      if (!name) e.name = "name_required";
      else if (name.length > 120) e.name = "name_too_long";
      const relation = NOMINEE_RELATIONS.find((r) => r === p.relation);
      if (!relation) e.relation = "invalid_relation";
      let phone: string | null = null;
      if (clean(p.phone)) {
        phone = normalizeBdPhone(p.phone!);
        if (!phone) e.phone = "invalid_phone";
      }
      const bp = parseSharePercent(p.share ?? "");
      if (bp === null) e.share = "invalid_share";
      else totalBp += bp;
      const guardian = p.minor ? clean(p.guardianName) : null;
      if (p.minor && !guardian) e.guardianName = "guardian_required";
      else if (guardian && guardian.length > 120) e.guardianName = "name_too_long";
      const pay = payment(p, e);
      if (Object.keys(e).length) {
        payeeErrors[i] = e;
        return;
      }
      prepared.push({
        position: i + 1,
        nomineeId: null,
        nameEn: BANGLA.test(name!) ? null : name,
        nameBn: BANGLA.test(name!) ? name : null,
        relation: relation as NomineeRelation,
        phone,
        minor: p.minor === true,
        guardianNameEn: guardian && !BANGLA.test(guardian) ? guardian : null,
        guardianNameBn: guardian && BANGLA.test(guardian) ? guardian : null,
        shareBp: bp!,
        ...pay!,
      });
    });
  }
  const payeesBad = Object.keys(payeeErrors).length > 0;
  if (Object.keys(errors).length || payeesBad) return { ok: false, errors, ...(payeesBad ? { payees: payeeErrors } : {}) };
  if (totalBp !== 10_000) return { ok: false, errors: { form: "shares_total" }, totalBp };

  const [open] = await tx
    .select({ id: deathSettlement.id, status: deathSettlement.status })
    .from(deathSettlement)
    .where(and(eq(deathSettlement.tenantId, tenantId), eq(deathSettlement.memberId, m.id), inArray(deathSettlement.status, ["pending", "approved"])));
  if (open) return { ok: false, errors: { form: open.status === "pending" ? "already_pending" : "already_settled" } };
  const blockers = await deathBlockers(ctx, m.id);
  if (blockers.length) return { ok: false, errors: { form: blockers[0] }, blockers };

  const [row] = await tx
    .insert(deathSettlement)
    .values({
      tenantId,
      memberId: m.id,
      dateOfDeath: date,
      proofKind: proofKind!,
      proofRef,
      payeeSource: source!,
      heirshipRef,
      recoverLoans: input.recoverLoans,
      note,
      requestedBy: actor.userId,
      submitKey: input.submitKey,
    })
    .returning({ id: deathSettlement.id });
  await tx.insert(deathSettlementPayee).values(prepared.map((p) => ({ ...p, tenantId, settlementId: row!.id })));
  await recordAudit(ctx, {
    actorUserId: actor.userId,
    action: "member.death.request",
    entityType: "member",
    entityId: m.id,
    after: {
      settlementId: row!.id,
      dateOfDeath: date,
      proofKind,
      proofRef,
      payeeSource: source,
      heirshipRef,
      recoverLoans: input.recoverLoans,
      payees: prepared.map((p) => ({ nameEn: p.nameEn, nameBn: p.nameBn, relation: p.relation, shareBp: p.shareBp, method: p.paymentMethod })),
    },
    device: actor.device,
  });
  return { ok: true, settlementId: row!.id, replayed: false };
}

function payment(p: DeathPayeeInput, e: Partial<Record<keyof DeathPayeeInput, DeathPayeeError>>) {
  const method = PAY_METHODS.find((x) => x === p.method);
  if (!method) e.method = "invalid_method";
  const ref = method === "cash" ? null : clean(p.paymentRef);
  if (method === "mobile_wallet" && !ref) e.paymentRef = "ref_required";
  if (ref && ref.length > MAX_REF) e.paymentRef = "ref_too_long";
  return method ? { paymentMethod: method, paymentRef: ref } : undefined;
}

// ---------- Deciding ----------

export interface DeathDecision {
  settlementId: string;
  userId: string;
  device?: string;
  /** What the approving officer saw as the payout; refused if it changed since. */
  expectedNet?: bigint;
}

export type DeathDecisionError = "not_found" | "decided" | "self_decision" | "not_maker" | "note_required" | "amount_changed" | DeathBlocker;

export type DeathDecisionResult =
  | { ok: true; settled?: { gross: bigint; recovered: bigint; paidOut: bigint; entryNos: bigint[] } }
  | { ok: false; error: DeathDecisionError; blockers?: DeathBlocker[] };

async function lockSettlement({ tx, tenantId }: TenantTx, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return undefined;
  const [row] = await tx
    .select()
    .from(deathSettlement)
    .where(and(eq(deathSettlement.tenantId, tenantId), eq(deathSettlement.id, id)))
    .for("update");
  return row;
}

/** The second officer approves: everything in the header comment, in this transaction. */
export async function approveDeathSettlement(ctx: TenantTx, d: DeathDecision): Promise<DeathDecisionResult> {
  const { tx, tenantId } = ctx;
  const s = await lockSettlement(ctx, d.settlementId);
  if (!s) return { ok: false, error: "not_found" };
  if (s.status !== "pending") return { ok: false, error: "decided" };
  if (s.requestedBy === d.userId) return { ok: false, error: "self_decision" };
  const m = (await lockMember(ctx, s.memberId))!;
  await lockLoansOf(ctx, s.memberId);
  // Deposits, withdrawals and corrections take this lock per account; holding
  // it means none of them lands in an account this approval is closing.
  for (const a of await memberAccounts(ctx, s.memberId)) {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`savings_withdrawal:${tenantId}:${a.id}`}))`);
  }
  const blockers = await deathBlockers(ctx, s.memberId);
  if (blockers.length) return { ok: false, error: blockers[0]!, blockers };

  const plan = await deathPlan(ctx, s.memberId, s.recoverLoans);
  if (d.expectedNet !== undefined && d.expectedNet !== plan.net) return { ok: false, error: "amount_changed" };
  const payees = await tx
    .select()
    .from(deathSettlementPayee)
    .where(and(eq(deathSettlementPayee.tenantId, tenantId), eq(deathSettlementPayee.settlementId, s.id)))
    .orderBy(asc(deathSettlementPayee.position));
  const amounts = splitByShares(plan.net, payees.map((p) => p.shareBp));
  const today = await businessDate(ctx);

  await tx
    .update(deathSettlement)
    .set({
      status: "approved",
      decidedBy: d.userId,
      decidedAt: sql`now()`,
      shareAmount: plan.shares.amount,
      savingsAmount: plan.savingsTotal,
      loanRecovered: plan.recovered,
      paidOut: plan.net,
      loanLeftOwing: plan.loans.reduce((sum, l) => sum + l.leftOwing, 0n),
      settledOn: today,
    })
    .where(and(eq(deathSettlement.tenantId, tenantId), eq(deathSettlement.id, s.id)));

  await ensureChartAccount(ctx, "deceased_payable");
  const acc = await accountIdsByKey(ctx, ["share_capital", "member_savings", "deceased_payable", "cash_in_hand", "bank", "mobile_wallet"] as const);
  const entryNos: bigint[] = [];
  const who = `member #${m.memberNo}`;
  const record = async (kind: "shares" | "savings" | "loan" | "payee", amount: bigint, journalEntryId: string, target: { savingsAccountId?: string; loanId?: string; payeeId?: string } = {}) =>
    tx.insert(deathSettlementEntry).values({ tenantId, settlementId: s.id, kind, amount, journalEntryId, ...target });

  // 1. Shares and savings move to the payable account.
  if (plan.shares.amount > 0n) {
    const posted = await postEntry(ctx, {
      branchId: m.branchId,
      source: "death_settlement",
      narration: `Share capital of deceased ${who} moved to nominees' payable`,
      createdBy: d.userId,
      idempotencyKey: `death_settlement:${s.id}:shares`,
      device: d.device,
      lines: [
        { accountId: acc.share_capital, debit: plan.shares.amount, memberId: s.memberId },
        { accountId: acc.deceased_payable, credit: plan.shares.amount, memberId: s.memberId },
      ],
    });
    const price = plan.shares.count > 0 ? plan.shares.amount / BigInt(plan.shares.count) : plan.shares.amount;
    await tx.insert(shareTransaction).values({
      tenantId,
      memberId: s.memberId,
      kind: "refund",
      shares: Math.max(1, plan.shares.count),
      price: price > 0n ? price : 1n,
      amount: plan.shares.amount,
      paymentMethod: "transfer",
      journalEntryId: posted.entry.id,
      businessDate: posted.entry.businessDate,
      createdBy: d.userId,
    });
    await record("shares", plan.shares.amount, posted.entry.id);
    entryNos.push(posted.entry.entryNo);
  }
  for (const a of plan.savings) {
    if (a.balance <= 0n) continue;
    const posted = await postEntry(ctx, {
      branchId: m.branchId,
      source: "death_settlement",
      narration: `Savings of deceased ${who} moved to nominees' payable: ${a.productCode} account #${a.accountNo}`,
      createdBy: d.userId,
      idempotencyKey: `death_settlement:${s.id}:savings:${a.accountId}`,
      device: d.device,
      lines: [
        { accountId: acc.member_savings, debit: a.balance, memberId: s.memberId, savingsAccountId: a.accountId },
        { accountId: acc.deceased_payable, credit: a.balance, memberId: s.memberId },
      ],
    });
    await tx.insert(savingsTransaction).values({
      tenantId,
      accountId: a.accountId,
      kind: "withdrawal",
      amount: a.balance,
      channel: "office",
      paymentMethod: "transfer",
      journalEntryId: posted.entry.id,
      businessDate: posted.entry.businessDate,
      createdBy: d.userId,
    });
    await record("savings", a.balance, posted.entry.id, { savingsAccountId: a.accountId });
    entryNos.push(posted.entry.entryNo);
  }

  // 2. Loans recovered from it.
  for (const r of plan.recoveries) {
    const posted = await recoverFromEstate(ctx, r, { settlementId: s.id, createdBy: d.userId, device: d.device });
    await record("loan", r.amount, posted.journalEntryId, { loanId: r.loanId });
    entryNos.push(posted.entryNo);
  }

  // 3. The rest paid out to the payees.
  for (const [i, p] of payees.entries()) {
    const amount = amounts[i]!;
    if (amount <= 0n) continue;
    const name = p.nameEn ?? p.nameBn;
    const guardian = p.minor ? `, received by guardian ${p.guardianNameEn ?? p.guardianNameBn}` : "";
    const ref = p.paymentRef ? `, ref ${p.paymentRef}` : "";
    const payKey = ACCOUNT_FOR[p.paymentMethod as PayMethod];
    const posted = await postEntry(ctx, {
      branchId: m.branchId,
      source: "death_settlement",
      narration: `Death settlement of ${who} paid to ${s.payeeSource === "heirs" ? "heir" : "nominee"} ${name} (${p.relation}, ${p.shareBp / 100}%)${guardian}${ref}`,
      createdBy: d.userId,
      idempotencyKey: `death_settlement:${s.id}:payee:${p.id}`,
      device: d.device,
      lines: [
        { accountId: acc.deceased_payable, debit: amount, memberId: s.memberId },
        { accountId: acc[payKey], credit: amount },
      ],
    });
    await record("payee", amount, posted.entry.id, { payeeId: p.id });
    entryNos.push(posted.entry.entryNo);
  }

  // 4. Close the accounts; the member is deceased.
  const accountIds = plan.savings.map((a) => a.accountId);
  if (accountIds.length) {
    await tx
      .update(savingsAccount)
      .set({ status: "closed" })
      .where(and(eq(savingsAccount.tenantId, tenantId), inArray(savingsAccount.id, accountIds)));
  }
  await tx.update(member).set({ status: "deceased" }).where(and(eq(member.tenantId, tenantId), eq(member.id, s.memberId)));
  await recordAudit(ctx, {
    actorUserId: d.userId,
    action: "member.death.approve",
    entityType: "member",
    entityId: s.memberId,
    after: {
      settlementId: s.id,
      dateOfDeath: s.dateOfDeath,
      shares: plan.shares.amount,
      savings: plan.savingsTotal,
      loanRecovered: plan.recovered,
      paidOut: plan.net,
      payees: payees.map((p, i) => ({ payeeId: p.id, shareBp: p.shareBp, amount: amounts[i] })),
      loansLeftOwing: plan.loans.filter((l) => l.leftOwing > 0n).map((l) => ({ loanNo: l.loanNo, owing: l.leftOwing })),
      entryNos,
      closedAccounts: accountIds.length,
    },
    device: d.device,
  });
  return { ok: true, settled: { gross: plan.gross, recovered: plan.recovered, paidOut: plan.net, entryNos } };
}

/** The second officer turns the request down, with a reason. Nothing is posted. */
export async function rejectDeathSettlement(ctx: TenantTx, d: DeathDecision & { note: string }): Promise<DeathDecisionResult> {
  const note = d.note.trim();
  if (!note) return { ok: false, error: "note_required" };
  return decide(ctx, d, "rejected", note.slice(0, MAX_DEATH_NOTE));
}

/** The officer who entered the request takes it back (to fix a mistake, say). */
export async function cancelDeathSettlement(ctx: TenantTx, d: DeathDecision & { note?: string }): Promise<DeathDecisionResult> {
  return decide(ctx, d, "cancelled", d.note?.trim().slice(0, MAX_DEATH_NOTE) || null);
}

async function decide(ctx: TenantTx, d: DeathDecision, status: "rejected" | "cancelled", note: string | null): Promise<DeathDecisionResult> {
  const s = await lockSettlement(ctx, d.settlementId);
  if (!s) return { ok: false, error: "not_found" };
  if (s.status !== "pending") return { ok: false, error: "decided" };
  if (status === "rejected" && s.requestedBy === d.userId) return { ok: false, error: "self_decision" };
  if (status === "cancelled" && s.requestedBy !== d.userId) return { ok: false, error: "not_maker" };
  await ctx.tx
    .update(deathSettlement)
    .set({ status, decidedBy: d.userId, decidedAt: sql`now()`, decisionNote: note })
    .where(and(eq(deathSettlement.tenantId, ctx.tenantId), eq(deathSettlement.id, s.id)));
  await recordAudit(ctx, {
    actorUserId: d.userId,
    action: status === "rejected" ? "member.death.reject" : "member.death.cancel",
    entityType: "member",
    entityId: s.memberId,
    after: { settlementId: s.id, note },
    device: d.device,
  });
  return { ok: true };
}

// ---------- Reading ----------

export interface DeathPayeeView {
  id: string;
  position: number;
  nomineeId: string | null;
  nameEn: string | null;
  nameBn: string | null;
  relation: NomineeRelation;
  phone: string | null;
  minor: boolean;
  guardianNameEn: string | null;
  guardianNameBn: string | null;
  shareBp: number;
  paymentMethod: PayMethod;
  paymentRef: string | null;
  /** Paid on approval, with its voucher number. */
  paid: { amount: bigint; entryNo: bigint } | null;
}

type UserRef = { id: string; nameEn: string | null; nameBn: string | null };

export interface DeathSettlementView {
  id: string;
  memberId: string;
  dateOfDeath: string;
  proofKind: DeathProof;
  proofRef: string | null;
  payeeSource: PayeeSource;
  heirshipRef: string | null;
  recoverLoans: boolean;
  note: string | null;
  status: DeathStatus;
  createdAt: Date;
  decidedAt: Date | null;
  decisionNote: string | null;
  settledOn: string | null;
  shareAmount: bigint | null;
  savingsAmount: bigint | null;
  loanRecovered: bigint | null;
  paidOut: bigint | null;
  loanLeftOwing: bigint | null;
  requestedBy: UserRef;
  decidedBy: UserRef | null;
  payees: DeathPayeeView[];
  /** Every voucher approval posted, oldest first, with what it was for. */
  entries: {
    kind: "shares" | "savings" | "loan" | "payee";
    amount: bigint;
    entryNo: bigint;
    /** For a loan recovered: which loan, and how it split into principal and charge. */
    loan: { id: string; no: number; code: string; principal: bigint; interest: bigint } | null;
  }[];
}

function userName(col: "requested_by" | "decided_by", lang: "en" | "bn") {
  return sql<string | null>`(select u.name_${sql.raw(lang)} from app_user u where u.tenant_id = "death_settlement"."tenant_id" and u.id = "death_settlement".${sql.raw(`"${col}"`)})`;
}

/** The member's death settlement requests, newest first. */
export async function memberDeathSettlements(ctx: TenantTx, memberId: string): Promise<DeathSettlementView[]> {
  const { tx, tenantId } = ctx;
  if (!/^[0-9a-f-]{36}$/i.test(memberId)) return [];
  const rows = await tx
    .select({
      s: deathSettlement,
      requestedEn: userName("requested_by", "en"),
      requestedBn: userName("requested_by", "bn"),
      decidedEn: userName("decided_by", "en"),
      decidedBn: userName("decided_by", "bn"),
    })
    .from(deathSettlement)
    .where(and(eq(deathSettlement.tenantId, tenantId), eq(deathSettlement.memberId, memberId)))
    .orderBy(desc(deathSettlement.createdAt));
  if (!rows.length) return [];
  const ids = rows.map((r) => r.s.id);
  const payees = await tx
    .select()
    .from(deathSettlementPayee)
    .where(and(eq(deathSettlementPayee.tenantId, tenantId), inArray(deathSettlementPayee.settlementId, ids)))
    .orderBy(asc(deathSettlementPayee.position));
  // Journal tables are read through SQL: only the ledger module touches them in code.
  const entries = await tx.execute<{
    settlement_id: string;
    kind: "shares" | "savings" | "loan" | "payee";
    amount: string;
    entry_no: string;
    payee_id: string | null;
    loan_id: string | null;
    loan_no: number | null;
    loan_code: string | null;
    principal: string | null;
    interest: string | null;
  }>(sql`
    select e.settlement_id, e.kind::text as kind, e.amount::text, je.entry_no::text, e.payee_id,
           e.loan_id, l.loan_no, lp.code as loan_code, r.principal::text, r.interest::text
      from death_settlement_entry e
      join journal_entry je on je.tenant_id = e.tenant_id and je.id = e.journal_entry_id
      left join loan l on l.tenant_id = e.tenant_id and l.id = e.loan_id
      left join loan_product lp on lp.tenant_id = l.tenant_id and lp.id = l.product_id
      left join loan_repayment r on r.tenant_id = e.tenant_id and r.journal_entry_id = e.journal_entry_id
     where e.tenant_id = ${tenantId} and e.settlement_id in (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})
     order by je.entry_no`);
  return rows.map(({ s, ...r }) => {
    const mine = entries.rows.filter((e) => e.settlement_id === s.id);
    return {
      id: s.id,
      memberId: s.memberId,
      dateOfDeath: s.dateOfDeath,
      proofKind: s.proofKind,
      proofRef: s.proofRef,
      payeeSource: s.payeeSource,
      heirshipRef: s.heirshipRef,
      recoverLoans: s.recoverLoans,
      note: s.note,
      status: s.status,
      createdAt: s.createdAt,
      decidedAt: s.decidedAt,
      decisionNote: s.decisionNote,
      settledOn: s.settledOn,
      shareAmount: s.shareAmount,
      savingsAmount: s.savingsAmount,
      loanRecovered: s.loanRecovered,
      paidOut: s.paidOut,
      loanLeftOwing: s.loanLeftOwing,
      requestedBy: { id: s.requestedBy, nameEn: r.requestedEn, nameBn: r.requestedBn },
      decidedBy: s.decidedBy ? { id: s.decidedBy, nameEn: r.decidedEn, nameBn: r.decidedBn } : null,
      payees: payees
        .filter((p) => p.settlementId === s.id)
        .map((p) => {
          const e = mine.find((x) => x.payee_id === p.id);
          return {
            id: p.id,
            position: p.position,
            nomineeId: p.nomineeId,
            nameEn: p.nameEn,
            nameBn: p.nameBn,
            relation: p.relation,
            phone: p.phone,
            minor: p.minor,
            guardianNameEn: p.guardianNameEn,
            guardianNameBn: p.guardianNameBn,
            shareBp: p.shareBp,
            paymentMethod: p.paymentMethod as PayMethod,
            paymentRef: p.paymentRef,
            paid: e ? { amount: BigInt(e.amount), entryNo: BigInt(e.entry_no) } : null,
          };
        }),
      entries: mine.map((e) => ({
        kind: e.kind,
        amount: BigInt(e.amount),
        entryNo: BigInt(e.entry_no),
        loan: e.loan_id
          ? { id: e.loan_id, no: e.loan_no!, code: e.loan_code!, principal: BigInt(e.principal ?? 0), interest: BigInt(e.interest ?? 0) }
          : null,
      })),
    };
  });
}

/** Death settlements waiting for someone other than this officer to decide. */
export async function deathSettlementsForChecker({ tx, tenantId }: TenantTx, userId: string): Promise<number> {
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(deathSettlement)
    .where(and(eq(deathSettlement.tenantId, tenantId), eq(deathSettlement.status, "pending"), sql`${deathSettlement.requestedBy} <> ${userId}`));
  return row?.n ?? 0;
}
