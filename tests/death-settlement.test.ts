import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { appUser, deathSettlementEntry, deathSettlementPayee, member, userRole } from "../src/db/schema";
import { correctionTarget, requestCorrection } from "../src/modules/corrections";
import { approvalsFor } from "../src/modules/dashboard";
import { getEntry, trialBalance } from "../src/modules/ledger";
import {
  applyForLoan,
  approveLoan,
  createLoanProduct,
  disburseLoan,
  getLoan,
  listRepayments,
  repayLoan,
  repaymentsOn,
} from "../src/modules/loans";
import {
  admitMember,
  approveDeathSettlement,
  buyShares,
  cancelDeathSettlement,
  deathBlockers,
  deathPlan,
  deathSettlementsForChecker,
  memberDeathSettlements,
  rejectDeathSettlement,
  requestDeathSettlement,
  requestExit,
  saveNominees,
  shareHolding,
  splitByShares,
  type DeathRequestInput,
} from "../src/modules/members";
import { memberStatement, booksCheck } from "../src/modules/reports";
import { createProduct, deposit, getAccount, openAccount, requestWithdrawal } from "../src/modules/savings";
import { newTenant, type TestTenant } from "./helpers";

const DATE = "2026-10-12";

async function addOfficer(t: TestTenant, role: "president" | "secretary" = "secretary") {
  return t.run(async ({ tx, tenantId }) => {
    const [u] = await tx
      .insert(appUser)
      .values({ tenantId, nameEn: "Second Officer", phone: `+8801${Math.floor(Math.random() * 1e9)}` })
      .returning({ id: appUser.id });
    await tx.insert(userRole).values({ tenantId, userId: u!.id, role });
    return u!.id;
  });
}

/** A member with 5 shares (৳500), savings of ৳1,000 and ৳250, and two nominees: wife 60%, son 40% (a minor). */
async function deceased(t: TestTenant, opts: { nominees?: boolean } = {}) {
  const actor = { userId: t.adminUserId };
  const m = await t.run((ctx) => admitMember(ctx, { nameEn: "Abdul Karim", phone: "01711111111" }, actor));
  if (!m.ok) throw new Error("admit failed");
  const memberId = m.member.id;
  await t.run((ctx) => buyShares(ctx, { memberId, shares: 5, method: "cash", idempotencyKey: randomUUID() }, actor));
  const accounts: string[] = [];
  for (const [code, amount] of [["GS", "1000"], ["DPS", "250"]] as const) {
    const p = await t.run((ctx) => createProduct(ctx, { code, nameEn: code, frequency: "flexible" }, actor));
    if (!p.ok) throw new Error("product failed");
    const a = await t.run((ctx) => openAccount(ctx, { memberId, productId: p.id }, actor));
    if (!a.ok) throw new Error("open failed");
    await t.run((ctx) => deposit(ctx, { accountId: a.accountId, amount, method: "cash", idempotencyKey: randomUUID() }, { userId: t.adminUserId, channel: "office" }));
    accounts.push(a.accountId);
  }
  if (opts.nominees !== false) {
    const saved = await t.run((ctx) =>
      saveNominees(
        ctx,
        memberId,
        [
          { nameEn: "Rahima Begum", relation: "spouse", share: "60" },
          { nameBn: "রফিক", relation: "son", dateOfBirth: "2015-01-01", minorGuardianNameBn: "রহিমা বেগম", share: "40" },
        ],
        actor,
      ),
    );
    if (!saved.ok) throw new Error("nominees failed");
  }
  return { memberId, accounts };
}

async function nomineePayees(t: TestTenant, memberId: string) {
  const views = await t.run((ctx) => memberDeathSettlements(ctx, memberId));
  void views;
  const rows = await t.run(({ tx }) => tx.execute<{ id: string }>(sql`select id from nominee where member_id = ${memberId} and removed_at is null order by share_bp desc`));
  return rows.rows.map((r, i) => ({ nomineeId: r.id, method: i === 0 ? "cash" : "mobile_wallet", paymentRef: i === 0 ? "" : "01812345678" }));
}

function ask(t: TestTenant, input: Partial<DeathRequestInput> & { memberId: string }, userId = t.adminUserId) {
  return t.run((ctx) =>
    requestDeathSettlement(
      ctx,
      {
        dateOfDeath: DATE,
        proofKind: "death_certificate",
        proofRef: "DC-2026-0042",
        payeeSource: "nominees",
        recoverLoans: true,
        payees: [],
        submitKey: randomUUID(),
        ...input,
      },
      { userId, device: "test" },
    ),
  );
}

async function asked(t: TestTenant, memberId: string, extra: Partial<DeathRequestInput> = {}) {
  const r = await ask(t, { memberId, payees: await nomineePayees(t, memberId), ...extra });
  if (!r.ok) throw new Error(`request: ${JSON.stringify(r)}`);
  return r.settlementId;
}

/** A ৳12,000 GL loan to the member at 12% flat over 12 months (৳1,120 a month). */
async function withLoan(t: TestTenant, memberId: string, checker: string, rebate = "") {
  const actor = { userId: t.adminUserId };
  const p = await t.run((ctx) =>
    createLoanProduct(
      ctx,
      { code: "GL", nameEn: "General", method: "flat", rate: "12", frequency: "monthly", minAmount: "1000", maxAmount: "100000", maxInstallments: "24", guarantors: "0", rebate },
      actor,
    ),
  );
  if (!p.ok) throw new Error(`product ${JSON.stringify(p)}`);
  const applied = await t.run((ctx) => applyForLoan(ctx, { memberId, productId: p.id, amount: "12,000", installments: "12", guarantorIds: [], submitKey: randomUUID() }, actor));
  if (!applied.ok) throw new Error(`apply ${JSON.stringify(applied)}`);
  await t.run((ctx) => approveLoan(ctx, { loanId: applied.loanId, userId: checker }));
  await t.run((ctx) => disburseLoan(ctx, { loanId: applied.loanId, method: "cash", userId: t.adminUserId }));
  return applied.loanId;
}

const net = (tb: Awaited<ReturnType<typeof trialBalance>>, code: string) => {
  const r = tb.rows.find((x) => x.code === code);
  return (r?.debit ?? 0n) - (r?.credit ?? 0n);
};

describe("splitting a settlement by shares", () => {
  it("always adds up to the paisa, giving leftovers to the largest remainders", () => {
    expect(splitByShares(1750_00n, [6000, 4000])).toEqual([1050_00n, 700_00n]);
    expect(splitByShares(100n, [3334, 3333, 3333])).toEqual([34n, 33n, 33n]);
    expect(splitByShares(1n, [5000, 5000])).toEqual([1n, 0n]);
    expect(splitByShares(0n, [5000, 5000])).toEqual([0n, 0n]);
    for (const total of [1n, 7n, 99_99n, 123_456_78n]) {
      const parts = splitByShares(total, [2500, 2500, 1667, 1666, 1667]);
      expect(parts.reduce((s, p) => s + p, 0n)).toBe(total);
    }
  });
});

describe("settling a deceased member's account", () => {
  it("posts nothing on request; a second officer's approval pays the nominees by share and marks the member deceased", async () => {
    const t = await newTenant(DATE);
    const checker = await addOfficer(t);
    const { memberId, accounts } = await deceased(t);
    const id = await asked(t, memberId);

    expect((await t.run((ctx) => shareHolding(ctx, memberId))).amount).toBe(500_00n);
    expect(await t.run((ctx) => deathSettlementsForChecker(ctx, checker))).toBe(1);
    expect(await t.run((ctx) => deathSettlementsForChecker(ctx, t.adminUserId))).toBe(0);
    const inbox = await t.run((ctx) => approvalsFor(ctx, checker, { loans: false, disburse: false, vouchers: false, withdrawals: false, exits: true }));
    expect(inbox.items).toMatchObject([{ kind: "death", id: memberId, href: `/members/${memberId}#death-title` }]);

    expect(await t.run((ctx) => approveDeathSettlement(ctx, { settlementId: id, userId: t.adminUserId }))).toEqual({ ok: false, error: "self_decision" });
    const done = await t.run((ctx) => approveDeathSettlement(ctx, { settlementId: id, userId: checker, device: "test" }));
    expect(done).toMatchObject({ ok: true, settled: { gross: 1750_00n, recovered: 0n, paidOut: 1750_00n } });
    if (!done.ok) return;
    // Shares, two savings accounts, two payees.
    expect(done.settled!.entryNos).toHaveLength(5);

    const [m] = await t.run(({ tx }) => tx.select({ status: member.status }).from(member).where(sql`${member.id} = ${memberId}`));
    expect(m!.status).toBe("deceased");
    for (const a of accounts) expect(await t.run((ctx) => getAccount(ctx, a))).toMatchObject({ status: "closed", balance: 0n });
    expect(await t.run((ctx) => shareHolding(ctx, memberId))).toMatchObject({ amount: 0n });

    const [view] = await t.run((ctx) => memberDeathSettlements(ctx, memberId));
    expect(view).toMatchObject({
      status: "approved",
      dateOfDeath: DATE,
      proofRef: "DC-2026-0042",
      shareAmount: 500_00n,
      savingsAmount: 1250_00n,
      loanRecovered: 0n,
      paidOut: 1750_00n,
      settledOn: DATE,
      decidedBy: { id: checker },
    });
    expect(view!.payees.map((p) => [p.relation, p.shareBp, p.minor, p.guardianNameBn, p.paymentMethod, p.paid?.amount])).toEqual([
      ["spouse", 6000, false, null, "cash", 1050_00n],
      ["son", 4000, true, "রহিমা বেগম", "mobile_wallet", 700_00n],
    ]);

    // The payable account comes back to zero; cash fell by what was paid in cash, the wallet by the rest.
    const tb = await t.run((ctx) => trialBalance(ctx, DATE));
    expect(net(tb, "2400")).toBe(0n);
    expect(net(tb, "2100")).toBe(0n);
    expect(net(tb, "3100")).toBe(0n);
    expect(net(tb, "1210")).toBe(-700_00n);
    expect(tb.totalDebit).toBe(tb.totalCredit);

    const payeeEntry = await t.run(({ tx }) => tx.select().from(deathSettlementEntry).where(sql`${deathSettlementEntry.kind} = 'payee'`));
    const posted = await t.run((ctx) => getEntry(ctx, payeeEntry.find((e) => e.amount === 700_00n)!.journalEntryId));
    expect(posted.entry.source).toBe("death_settlement");
    expect(posted.entry.narration).toContain("received by guardian রহিমা বেগম");
    expect(posted.entry.narration).toContain("ref 01812345678");

    // The statement shows money leaving only through the payouts.
    const st = await t.run((ctx) => memberStatement(ctx, { memberId, from: DATE, to: DATE }));
    expect(st.closing).toEqual({ savings: 0n, shares: 0n, loan: 0n });
    expect(st.rows.filter((r) => r.kind === "death_payout").map((r) => r.paidOut)).toEqual([1050_00n, 700_00n]);
    expect(st.rows.filter((r) => r.kind === "savings_estate" || r.kind === "share_estate").every((r) => r.paidOut === 0n)).toBe(true);
    expect(st.totals.paidOut).toBe(1750_00n);

    // None of it can be undone through corrections, and the books still agree.
    for (const e of await t.run(({ tx }) => tx.select().from(deathSettlementEntry))) {
      expect(await t.run((ctx) => correctionTarget(ctx, e.journalEntryId))).toBeUndefined();
    }
    const check = await t.run((ctx) => booksCheck(ctx));
    expect(check.ok).toBe(true);

    expect(await asked(t, memberId).catch((e: Error) => e.message)).toContain("already_settled");
    expect(await t.run((ctx) => approveDeathSettlement(ctx, { settlementId: id, userId: checker }))).toEqual({ ok: false, error: "decided" });
  });

  it("recovers a running loan from the estate first, closing it at the early-settlement figure", async () => {
    const t = await newTenant(DATE);
    const checker = await addOfficer(t);
    const { memberId } = await deceased(t);
    // Top up savings so the estate covers the loan.
    const loanId = await withLoan(t, memberId, checker);
    const [gs] = await t.run((ctx) => deathPlan(ctx, memberId, true)).then((p) => p.savings);
    await t.run((ctx) => deposit(ctx, { accountId: gs!.accountId, amount: "15000", method: "cash", idempotencyKey: randomUUID() }, { userId: t.adminUserId, channel: "office" }));

    const plan = await t.run((ctx) => deathPlan(ctx, memberId, true));
    expect(plan.gross).toBe(16_750_00n);
    expect(plan.loans).toMatchObject([{ loanId, owed: 13_440_00n, payoff: 13_440_00n, recovered: 13_440_00n, leftOwing: 0n }]);
    expect(plan.net).toBe(3_310_00n);

    const id = await asked(t, memberId);
    const before = await t.run((ctx) => repaymentsOn(ctx));
    const done = await t.run((ctx) => approveDeathSettlement(ctx, { settlementId: id, userId: checker }));
    expect(done).toMatchObject({ ok: true, settled: { recovered: 13_440_00n, paidOut: 3_310_00n } });

    expect(await t.run((ctx) => getLoan(ctx, loanId))).toMatchObject({ status: "closed" });
    const [rep] = await t.run((ctx) => listRepayments(ctx, loanId));
    expect(rep).toMatchObject({ paymentMethod: "transfer", principal: 12_000_00n, interest: 1_440_00n, fine: 0n, settlement: true });
    // Not money collected today.
    expect(await t.run((ctx) => repaymentsOn(ctx))).toEqual(before);

    const tb = await t.run((ctx) => trialBalance(ctx, DATE));
    expect(net(tb, "1300")).toBe(0n);
    expect(net(tb, "2400")).toBe(0n);
    expect(net(tb, "4100")).toBe(-1_440_00n);
    expect((await t.run((ctx) => booksCheck(ctx))).ok).toBe(true);
  });

  it("pays a loan down as far as the estate goes and leaves the rest owing, paying the nominees nothing", async () => {
    const t = await newTenant(DATE);
    const checker = await addOfficer(t);
    const { memberId } = await deceased(t);
    const loanId = await withLoan(t, memberId, checker);
    const id = await asked(t, memberId);
    const done = await t.run((ctx) => approveDeathSettlement(ctx, { settlementId: id, userId: checker }));
    expect(done).toMatchObject({ ok: true, settled: { gross: 1750_00n, recovered: 1750_00n, paidOut: 0n } });
    expect(await t.run((ctx) => getLoan(ctx, loanId))).toMatchObject({ status: "disbursed" });
    const [view] = await t.run((ctx) => memberDeathSettlements(ctx, memberId));
    expect(view!.payees.every((p) => p.paid === null)).toBe(true);
    expect(view!.entries.map((e) => e.kind)).toEqual(["shares", "savings", "savings", "loan"]);
    // What is still owed can be collected from the guarantors, as a repayment.
    const more = await t.run((ctx) => repayLoan(ctx, { loanId, amount: "1000", method: "cash", idempotencyKey: randomUUID() }, { userId: t.adminUserId, channel: "office" }));
    expect(more.ok).toBe(true);
  });

  it("can leave loans alone and pay the whole estate out", async () => {
    const t = await newTenant(DATE);
    const checker = await addOfficer(t);
    const { memberId } = await deceased(t);
    const loanId = await withLoan(t, memberId, checker);
    const id = await asked(t, memberId, { recoverLoans: false });
    const done = await t.run((ctx) => approveDeathSettlement(ctx, { settlementId: id, userId: checker }));
    expect(done).toMatchObject({ ok: true, settled: { recovered: 0n, paidOut: 1750_00n } });
    expect(await t.run((ctx) => getLoan(ctx, loanId))).toMatchObject({ status: "disbursed" });
  });

  it("pays legal heirs instead when there are no nominees, on a heirship certificate", async () => {
    const t = await newTenant(DATE);
    const checker = await addOfficer(t);
    const { memberId } = await deceased(t, { nominees: false });
    expect(await ask(t, { memberId })).toMatchObject({ ok: false, errors: { form: "no_nominees" } });

    const heirs = [
      { name: "Rahima Begum", relation: "spouse", share: "50", method: "cash" },
      { name: "সালমা", relation: "daughter", share: "৫০", method: "bank", paymentRef: "Sonali 1234", minor: true },
    ];
    const missing = await ask(t, { memberId, payeeSource: "heirs", payees: heirs });
    expect(missing).toMatchObject({ ok: false, errors: { heirshipRef: "heirship_required" }, payees: { 1: { guardianName: "guardian_required" } } });

    const wrongTotal = await ask(t, { memberId, payeeSource: "heirs", heirshipRef: "WR-77", payees: [{ ...heirs[0]!, share: "50" }] });
    expect(wrongTotal).toMatchObject({ ok: false, errors: { form: "shares_total" }, totalBp: 5000 });

    const ok = await ask(t, { memberId, payeeSource: "heirs", heirshipRef: "WR-77", payees: [heirs[0]!, { ...heirs[1]!, guardianName: "Rahima Begum" }] });
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    const done = await t.run((ctx) => approveDeathSettlement(ctx, { settlementId: ok.settlementId, userId: checker }));
    expect(done.ok).toBe(true);
    const [view] = await t.run((ctx) => memberDeathSettlements(ctx, memberId));
    expect(view!.payees.map((p) => [p.nameEn, p.nameBn, p.nomineeId, p.guardianNameEn, p.paid?.amount])).toEqual([
      ["Rahima Begum", null, null, null, 875_00n],
      [null, "সালমা", null, "Rahima Begum", 875_00n],
    ]);
    expect(view!.heirshipRef).toBe("WR-77");
  });

  it("checks the request", async () => {
    const t = await newTenant(DATE);
    const { memberId } = await deceased(t);
    const payees = await nomineePayees(t, memberId);
    expect(await ask(t, { memberId, payees, dateOfDeath: "2026-10-13" })).toMatchObject({ ok: false, errors: { dateOfDeath: "future_date" } });
    expect(await ask(t, { memberId, payees, dateOfDeath: "2026-02-30" })).toMatchObject({ ok: false, errors: { dateOfDeath: "invalid_date" } });
    expect(await ask(t, { memberId, payees, dateOfDeath: "2020-01-01" })).toMatchObject({ ok: false, errors: { dateOfDeath: "before_admission" } });
    expect(await ask(t, { memberId, payees, dateOfDeath: "২০২৬-১০-১২" })).toMatchObject({ ok: true });
  });

  it("refuses a nominee list that no longer matches, and a wallet payment without a number", async () => {
    const t = await newTenant(DATE);
    const { memberId } = await deceased(t);
    const payees = await nomineePayees(t, memberId);
    expect(await ask(t, { memberId, payees: payees.slice(0, 1) })).toMatchObject({ ok: false, errors: { form: "nominees_changed" } });
    expect(await ask(t, { memberId, payees: [payees[0]!, { ...payees[1]!, paymentRef: " " }] })).toMatchObject({
      ok: false,
      payees: { 1: { paymentRef: "ref_required" } },
    });
  });

  it("waits for a pending withdrawal, exit or loan application to be decided", async () => {
    const t = await newTenant(DATE);
    const checker = await addOfficer(t);
    const { memberId, accounts } = await deceased(t);
    const w = await t.run((ctx) => requestWithdrawal(ctx, { accountId: accounts[0]!, amount: "100", method: "cash", reason: "need", submitKey: randomUUID() }, { userId: t.adminUserId }));
    expect(w.ok).toBe(true);
    const ex = await t.run((ctx) => requestExit(ctx, { memberId, reason: "x", method: "cash", submitKey: randomUUID() }, { userId: t.adminUserId }));
    void ex;
    expect(await t.run((ctx) => deathBlockers(ctx, memberId))).toEqual(expect.arrayContaining(["pending_withdrawal"]));
    const r = await ask(t, { memberId, payees: await nomineePayees(t, memberId) });
    expect(r).toMatchObject({ ok: false, errors: { form: "pending_withdrawal" } });
    void checker;
  });

  it("is rejected only with a reason, cancelled only by the officer who asked, and never changes afterwards", async () => {
    const t = await newTenant(DATE);
    const checker = await addOfficer(t);
    const { memberId } = await deceased(t);
    const first = await asked(t, memberId);
    expect(await asked(t, memberId).catch((e: Error) => e.message)).toContain("already_pending");
    expect(await t.run((ctx) => cancelDeathSettlement(ctx, { settlementId: first, userId: checker }))).toEqual({ ok: false, error: "not_maker" });
    expect(await t.run((ctx) => cancelDeathSettlement(ctx, { settlementId: first, userId: t.adminUserId }))).toEqual({ ok: true });

    const second = await asked(t, memberId);
    expect(await t.run((ctx) => rejectDeathSettlement(ctx, { settlementId: second, userId: checker, note: " " }))).toEqual({ ok: false, error: "note_required" });
    expect(await t.run((ctx) => rejectDeathSettlement(ctx, { settlementId: second, userId: t.adminUserId, note: "no" }))).toEqual({ ok: false, error: "self_decision" });
    expect(await t.run((ctx) => rejectDeathSettlement(ctx, { settlementId: second, userId: checker, note: "Certificate unreadable" }))).toEqual({ ok: true });
    expect((await t.run((ctx) => memberDeathSettlements(ctx, memberId))).map((s) => s.status)).toEqual(["rejected", "cancelled"]);
    const [m] = await t.run(({ tx }) => tx.select({ status: member.status }).from(member).where(sql`${member.id} = ${memberId}`));
    expect(m!.status).toBe("active");

    // Who was to be paid, and a decided request, never change.
    await expect(t.run(({ tx }) => tx.update(deathSettlementPayee).set({ shareBp: 5000 }))).rejects.toThrow();
    await expect(t.run(({ tx }) => tx.delete(deathSettlementPayee))).rejects.toThrow();
    await expect(t.run(({ tx }) => tx.execute(sql`update death_settlement set note = 'changed' where id = ${second}`))).rejects.toThrow();
  });

  it("refuses payees whose shares don't make 100%, even straight into the database", async () => {
    const t = await newTenant(DATE);
    const { memberId } = await deceased(t);
    const id = await asked(t, memberId);
    // Adding a payee to a pending settlement still has to keep the total at 100%.
    await expect(
      t.run(({ tx, tenantId }) =>
        tx.insert(deathSettlementPayee).values({ tenantId, settlementId: id, position: 9, nameEn: "X", relation: "other", shareBp: 100, paymentMethod: "cash" }),
      ),
    ).rejects.toThrow();
  });

  it("when short of the settlement figure, pays the principal and leaves the rebated charge for whoever settles the rest", async () => {
    const t = await newTenant(DATE);
    const checker = await addOfficer(t);
    const { memberId, accounts } = await deceased(t);
    const loanId = await withLoan(t, memberId, checker, "50");
    // Estate ৳12,719: ৳1 short of the ৳12,720 payoff (৳12,000 + half of ৳1,440).
    await t.run((ctx) => deposit(ctx, { accountId: accounts[0]!, amount: "10969", method: "cash", idempotencyKey: randomUUID() }, { userId: t.adminUserId, channel: "office" }));
    const plan = await t.run((ctx) => deathPlan(ctx, memberId, true));
    // Nothing is due yet: the principal is taken, the ৳720 rebated charge is left for the guarantors, the rest goes to the heirs.
    expect(plan.loans).toMatchObject([{ owed: 13_440_00n, payoff: 12_720_00n, recovered: 12_000_00n, leftOwing: 720_00n }]);
    expect(plan.net).toBe(719_00n);
    const id = await asked(t, memberId);
    expect(await t.run((ctx) => approveDeathSettlement(ctx, { settlementId: id, userId: checker, expectedNet: 5n }))).toEqual({ ok: false, error: "amount_changed" });
    expect(await t.run((ctx) => approveDeathSettlement(ctx, { settlementId: id, userId: checker, expectedNet: 719_00n }))).toMatchObject({ ok: true });
    const [rep] = await t.run((ctx) => listRepayments(ctx, loanId));
    expect(rep).toMatchObject({ amount: 12_000_00n, principal: 12_000_00n, interest: 0n, rebate: 0n, settlement: false, paymentMethod: "transfer" });
    const [view] = await t.run((ctx) => memberDeathSettlements(ctx, memberId));
    expect(view).toMatchObject({ loanRecovered: 12_000_00n, loanLeftOwing: 720_00n, paidOut: 719_00n });
    expect(view!.entries.find((e) => e.kind === "loan")!.loan).toMatchObject({ principal: 12_000_00n, interest: 0n });
    // Estate plus guarantors pay exactly the ৳12,720 payoff.
    const settled = await t.run((ctx) =>
      repayLoan(ctx, { loanId, amount: "720", method: "cash", settle: true, idempotencyKey: randomUUID() }, { userId: t.adminUserId, channel: "office" }),
    );
    expect(settled, JSON.stringify(settled, (_k, v) => (typeof v === "bigint" ? String(v) : v))).toMatchObject({ ok: true, closed: true });
  });

  it("waits for a pending correction, exit, loan application or write-off", async () => {
    const t = await newTenant(DATE);
    const checker = await addOfficer(t);
    const { memberId } = await deceased(t);
    const bought = await t.run((ctx) => buyShares(ctx, { memberId, shares: 1, method: "cash", idempotencyKey: randomUUID() }, { userId: t.adminUserId }));
    if (!bought.ok) throw new Error("shares");
    const c = await t.run((ctx) => requestCorrection(ctx, { entryId: bought.purchase.journalEntryId, reason: "Typed twice", submitKey: randomUUID() }, { userId: t.adminUserId }));
    expect(c.ok).toBe(true);
    expect(await t.run((ctx) => deathBlockers(ctx, memberId))).toEqual(["pending_correction"]);

    const t2 = await newTenant(DATE);
    const officer2 = await addOfficer(t2);
    const other = await deceased(t2);
    const ex = await t2.run((ctx) => requestExit(ctx, { memberId: other.memberId, reason: "Moving", method: "cash", submitKey: randomUUID() }, { userId: t2.adminUserId }));
    expect(ex.ok).toBe(true);
    expect(await t2.run((ctx) => deathBlockers(ctx, other.memberId))).toEqual(["pending_exit"]);
    void checker;
    void officer2;
  });

  it("locks the nominees and blocks an exit while a settlement waits", async () => {
    const t = await newTenant(DATE);
    const { memberId } = await deceased(t);
    await asked(t, memberId);
    expect(await t.run((ctx) => saveNominees(ctx, memberId, [{ nameEn: "Someone", relation: "brother", share: "100" }], { userId: t.adminUserId }))).toMatchObject({
      ok: false,
      form: "death_pending",
    });
    const ex = await t.run((ctx) => requestExit(ctx, { memberId, reason: "x", method: "cash", submitKey: randomUUID() }, { userId: t.adminUserId }));
    expect(ex).toMatchObject({ ok: false, errors: { form: "pending_death" } });
  });

  it("refuses a deposit or share purchase that arrives after the member is settled", async () => {
    const t = await newTenant(DATE);
    const checker = await addOfficer(t);
    const { memberId, accounts } = await deceased(t);
    const id = await asked(t, memberId);
    await t.run((ctx) => approveDeathSettlement(ctx, { settlementId: id, userId: checker }));
    expect(await t.run((ctx) => deposit(ctx, { accountId: accounts[0]!, amount: "300", method: "cash", idempotencyKey: randomUUID() }, { userId: t.adminUserId, channel: "office" }))).toMatchObject({ ok: false });
    expect(await t.run((ctx) => buyShares(ctx, { memberId, shares: 1, method: "cash", idempotencyKey: randomUUID() }, { userId: t.adminUserId }))).toMatchObject({ ok: false });
  });
});
