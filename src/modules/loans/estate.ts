import { and, asc, eq, inArray } from "drizzle-orm";
import type { TenantTx } from "@/db/client";
import { loan, loanProduct, loanRepayment, loanRepaymentLine, member, tenant } from "@/db/schema";
import { recordAudit } from "@/modules/audit/log";
import { accountIdsByKey, postEntry } from "@/modules/ledger";
import { outstanding, settlementQuote, type SettlementLine } from "./allocate";
import { scheduleState } from "./loans";

/*
 * Recovering a running loan from a deceased member's estate (their share
 * capital and savings, already moved to Payable to deceased members'
 * nominees by the death settlement). It is a repayment like any other, so
 * every report that reads loan_repayment sees the loan paid down, but no
 * cash moves: Dr the payable account, Cr Loans receivable for principal and
 * Cr Service charge / interest income for charge (cash basis: charge is
 * income when it is paid, and this is when it is paid). The method is
 * "transfer", which keeps it out of the cash collected.
 *
 * When the estate covers it, the loan closes at its early-settlement figure,
 * with the product's rebate on charge not yet due, the same as a living
 * member settling early. When it doesn't, the estate goes to the oldest
 * installments in the loan's allocation order and the rest stays owing, for
 * the guarantors or a write-off. No late fine is taken.
 */

export interface EstateLoan {
  loanId: string;
  loanNo: number;
  productCode: string;
  /** What closes the loan today (early-settlement figure). */
  payoff: bigint;
  /** Still owed in full, before any rebate. */
  owed: bigint;
}

export interface EstateRecovery {
  loanId: string;
  amount: bigint;
  principal: bigint;
  interest: bigint;
  rebate: bigint;
  /** True when this closes the loan. */
  closes: boolean;
  /** Left owing afterwards (0 when it closes). */
  leftOwing: bigint;
  lines: SettlementLine[];
}

/** The member's disbursed loans, oldest first, with what would close each today. */
export async function runningLoansOf(ctx: TenantTx, memberId: string): Promise<EstateLoan[]> {
  const { tx, tenantId } = ctx;
  const [day] = await tx.select({ d: tenant.businessDate }).from(tenant).where(eq(tenant.id, tenantId));
  const loans = await tx
    .select({ id: loan.id, loanNo: loan.loanNo, code: loanProduct.code, rebateBp: loan.settlementRebateBp })
    .from(loan)
    .innerJoin(loanProduct, and(eq(loanProduct.tenantId, loan.tenantId), eq(loanProduct.id, loan.productId)))
    .where(and(eq(loan.tenantId, tenantId), eq(loan.memberId, memberId), eq(loan.status, "disbursed")))
    .orderBy(asc(loan.disbursedOn), asc(loan.loanNo));
  const out: EstateLoan[] = [];
  for (const l of loans) {
    const rows = await scheduleState(ctx, l.id);
    out.push({ loanId: l.id, loanNo: l.loanNo, productCode: l.code, payoff: settlementQuote(rows, day!.d, l.rebateBp).total, owed: outstanding(rows).total });
  }
  return out;
}

/** How much of `available` would go to this loan, and how. Null when nothing is owed or nothing is available. */
export async function estateRecoveryQuote(ctx: TenantTx, loanId: string, available: bigint): Promise<EstateRecovery | null> {
  const { tx, tenantId } = ctx;
  if (available <= 0n) return null;
  const [l] = await tx.select().from(loan).where(and(eq(loan.tenantId, tenantId), eq(loan.id, loanId)));
  if (!l || l.status !== "disbursed") return null;
  const [day] = await tx.select({ d: tenant.businessDate }).from(tenant).where(eq(tenant.id, tenantId));
  const rows = await scheduleState(ctx, l.id);
  const owed = outstanding(rows).total;
  if (owed === 0n) return null;
  const quote = settlementQuote(rows, day!.d, l.settlementRebateBp);
  // A loan whose rebate lets off everything left has nothing to post.
  if (quote.total === 0n) return null;
  if (quote.total <= available) {
    return { loanId, amount: quote.total, principal: quote.principal, interest: quote.interest, rebate: quote.rebate, closes: true, leftOwing: 0n, lines: quote.lines };
  }
  // Short of the settlement figure. In this order: installments already due
  // (principal and charge), then the principal of the rest, then (only when
  // the product gives no rebate) their charge. Charge not yet due is left for
  // whoever settles the loan early, so the rebate on it isn't lost: taking it
  // now, unrebated, would make the heirs and guarantors pay more in total
  // than the payoff figure.
  const today = day!.d;
  const dueOn = new Map(rows.map((r) => [r.seq, r.dueOn]));
  let rest = available;
  const lines = new Map<number, SettlementLine>();
  const take = (seq: number, part: "principal" | "interest", owing: bigint) => {
    if (rest === 0n || owing <= 0n) return;
    const x = rest < owing ? rest : owing;
    rest -= x;
    const line = lines.get(seq) ?? { seq, principal: 0n, interest: 0n, rebate: 0n };
    line[part] += x;
    lines.set(seq, line);
  };
  const due = quote.lines.filter((q) => (dueOn.get(q.seq) ?? today) <= today);
  const later = quote.lines.filter((q) => (dueOn.get(q.seq) ?? today) > today);
  for (const q of due) {
    take(q.seq, "principal", q.principal);
    take(q.seq, "interest", q.interest);
  }
  for (const q of later) take(q.seq, "principal", q.principal);
  if (l.settlementRebateBp === 0) for (const q of later) take(q.seq, "interest", q.interest);
  const amount = available - rest;
  if (amount === 0n) return null;
  const split = [...lines.values()].sort((x, y) => x.seq - y.seq);
  const principal = split.reduce((sum, x) => sum + x.principal, 0n);
  const interest = split.reduce((sum, x) => sum + x.interest, 0n);
  // What would settle the loan today once this is taken.
  const after = rows.map((r) => {
    const x = lines.get(r.seq);
    return x ? { ...r, paidPrincipal: r.paidPrincipal + x.principal, paidInterest: r.paidInterest + x.interest } : r;
  });
  return {
    loanId,
    amount,
    principal,
    interest,
    rebate: 0n,
    closes: false,
    leftOwing: settlementQuote(after, today, l.settlementRebateBp).total,
    lines: split,
  };
}

/**
 * Posts one recovery worked out by estateRecoveryQuote, inside the death
 * settlement's transaction. The loan must already be locked by the caller.
 */
export async function recoverFromEstate(
  ctx: TenantTx,
  r: EstateRecovery,
  opts: { settlementId: string; createdBy: string; device?: string },
): Promise<{ journalEntryId: string; entryNo: bigint }> {
  const { tx, tenantId } = ctx;
  const [l] = await tx.select().from(loan).where(and(eq(loan.tenantId, tenantId), eq(loan.id, r.loanId)));
  const [owner] = await tx
    .select({ branchId: member.branchId, memberNo: member.memberNo, code: loanProduct.code })
    .from(member)
    .innerJoin(loanProduct, and(eq(loanProduct.tenantId, member.tenantId), eq(loanProduct.id, l!.productId)))
    .where(and(eq(member.tenantId, tenantId), eq(member.id, l!.memberId)));
  const acc = await accountIdsByKey(ctx, ["deceased_payable", "loans_receivable", "interest_income"] as const);
  const posted = await postEntry(ctx, {
    branchId: owner!.branchId,
    source: "death_settlement",
    narration:
      `Loan recovered from deceased member's estate: ${owner!.code} loan #${l!.loanNo}, member #${owner!.memberNo}` +
      (r.closes ? ", loan closed" : "") +
      (r.rebate > 0n ? `, rebate ${r.rebate / 100n}.${String(r.rebate % 100n).padStart(2, "0")} not charged` : ""),
    createdBy: opts.createdBy,
    idempotencyKey: `death_settlement:${opts.settlementId}:loan:${l!.id}`,
    device: opts.device,
    lines: [
      { accountId: acc.deceased_payable, debit: r.amount, memberId: l!.memberId },
      ...(r.principal > 0n ? [{ accountId: acc.loans_receivable, credit: r.principal, memberId: l!.memberId }] : []),
      ...(r.interest > 0n ? [{ accountId: acc.interest_income, credit: r.interest, memberId: l!.memberId }] : []),
    ],
  });
  const [rep] = await tx
    .insert(loanRepayment)
    .values({
      tenantId,
      loanId: l!.id,
      amount: r.amount,
      principal: r.principal,
      interest: r.interest,
      fine: 0n,
      rebate: r.rebate,
      settlement: r.closes,
      channel: "office",
      paymentMethod: "transfer",
      paymentRef: null,
      journalEntryId: posted.entry.id,
      businessDate: posted.entry.businessDate,
      createdBy: opts.createdBy,
    })
    .returning({ id: loanRepayment.id });
  const lines = r.lines.filter((x) => x.principal + x.interest + x.rebate > 0n);
  if (lines.length) await tx.insert(loanRepaymentLine).values(lines.map((x) => ({ tenantId, repaymentId: rep!.id, loanId: l!.id, ...x })));
  if (r.closes) {
    await tx
      .update(loan)
      .set({ status: "closed", closedOn: posted.entry.businessDate })
      .where(and(eq(loan.tenantId, tenantId), eq(loan.id, l!.id)));
  }
  await recordAudit(ctx, {
    actorUserId: opts.createdBy,
    action: "loan.repay",
    entityType: "loan",
    entityId: l!.id,
    after: {
      loanNo: l!.loanNo,
      entryNo: posted.entry.entryNo,
      amount: r.amount.toString(),
      principal: r.principal.toString(),
      interest: r.interest.toString(),
      installments: lines.map((x) => x.seq),
      paymentMethod: "transfer",
      deathSettlementId: opts.settlementId,
      ...(r.rebate > 0n ? { rebate: r.rebate.toString() } : {}),
      ...(r.closes ? { closed: true } : {}),
    },
    device: opts.device,
  });
  return { journalEntryId: posted.entry.id, entryNo: posted.entry.entryNo };
}

/** Locks the member's running loans, oldest first, so nothing is repaid under the settlement. */
export async function lockLoansOf(ctx: TenantTx, memberId: string): Promise<void> {
  const { tx, tenantId } = ctx;
  await tx
    .select({ id: loan.id })
    .from(loan)
    .where(and(eq(loan.tenantId, tenantId), eq(loan.memberId, memberId), inArray(loan.status, ["applied", "approved", "disbursed"])))
    .orderBy(asc(loan.id))
    .for("update");
}
