import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { withTenant } from "../src/db/client";
import { appUser, auditLog, loan, loanInstallment, loanProduct, loanProductEdit, loanProductEditField, userRole } from "../src/db/schema";
import { admitMember } from "../src/modules/members";
import {
  applyForLoan,
  approveLoan,
  createLoanProduct,
  disburseLoan,
  getLoan,
  getLoanProduct,
  loanProductEditHistory,
  setLoanProductActive,
  updateLoanProduct,
  type EditLoanProductInput,
} from "../src/modules/loans";
import { newTenant, owner, type TestTenant } from "./helpers";

const DATE = "2026-10-03";
const code = (c: string) => ({ cause: expect.objectContaining({ code: c }) });
const denied = code("42501");

async function addUser(t: TestTenant, role: "secretary" | "cashier", name: string) {
  return t.run(async ({ tx, tenantId }) => {
    const [u] = await tx
      .insert(appUser)
      .values({ tenantId, nameEn: name, phone: `+8801${Math.floor(1e8 + Math.random() * 9e8)}` })
      .returning({ id: appUser.id });
    await tx.insert(userRole).values({ tenantId, userId: u!.id, role });
    return u!.id;
  });
}

/** A somiti with two members, a 12%-flat monthly product (1% fee, ৳50 late fine), and a second officer. */
async function setup() {
  const t = await newTenant(DATE);
  const admit = async (nameEn: string, phone: string) => {
    const m = await t.run((ctx) => admitMember(ctx, { nameEn, phone }, { userId: t.adminUserId }));
    if (!m.ok) throw new Error("admit");
    return m.member.id;
  };
  const a = await admit("Borrower A", "01711111111");
  const b = await admit("Borrower B", "01722222222");
  const c = await admit("Borrower C", "01733333333");
  const p = await t.run((ctx) =>
    createLoanProduct(
      ctx,
      {
        code: "GL",
        nameEn: "General loan",
        method: "flat",
        rate: "12",
        frequency: "monthly",
        minAmount: "1000",
        maxAmount: "100000",
        maxInstallments: "24",
        fee: "1",
        lateFine: "50",
        guarantors: "0",
      },
      { userId: t.adminUserId },
    ),
  );
  if (!p.ok) throw new Error("product");
  const secretary = await addUser(t, "secretary", "Second Officer");
  return { t, members: [a, b, c] as const, productId: p.id, secretary };
}
type Setup = Awaited<ReturnType<typeof setup>>;

/** The product's current form, with overrides: what the edit page would post. */
function edit(s: Setup, input: Partial<EditLoanProductInput> = {}, userId = s.t.adminUserId) {
  return s.t.run(async (ctx) => {
    const p = await getLoanProduct(ctx, s.productId);
    const pct = (bp: number) => (bp / 100).toString();
    return updateLoanProduct(
      ctx,
      s.productId,
      {
        nameEn: p!.nameEn,
        nameBn: p!.nameBn ?? "",
        method: p!.method,
        chargeLabel: p!.chargeLabel,
        allocation: p!.allocation,
        rate: pct(p!.rateBp),
        frequency: p!.frequency,
        minAmount: (p!.minAmount / 100n).toString(),
        maxAmount: (p!.maxAmount / 100n).toString(),
        maxInstallments: String(p!.maxInstallments),
        fee: pct(p!.processingFeeBp),
        lateFine: p!.lateFine ? (p!.lateFine / 100n).toString() : "",
        rebate: pct(p!.settlementRebateBp),
        guarantors: String(p!.guarantors),
        expectedRevision: p!.revision,
        ...input,
      },
      { userId, device: "test-device" },
    );
  });
}

function apply(s: Setup, memberId: string, extra: Record<string, unknown> = {}) {
  return s.t.run((ctx) =>
    applyForLoan(ctx, { memberId, productId: s.productId, amount: "20,000", installments: "10", submitKey: randomUUID(), ...extra }, { userId: s.t.adminUserId }),
  );
}

describe("editing a loan product", () => {
  it("renames without a reason and records the old and new value", async () => {
    const s = await setup();
    const r = await edit(s, { nameEn: "  General   loan 2026 ", nameBn: "সাধারণ ঋণ" });
    expect(r).toEqual({ ok: true, changed: true, revision: 1, fields: ["nameEn", "nameBn"] });
    const p = await s.t.run((ctx) => getLoanProduct(ctx, s.productId));
    expect(p).toMatchObject({ code: "GL", nameEn: "General loan 2026", nameBn: "সাধারণ ঋণ", revision: 1 });

    const [h] = await s.t.run((ctx) => loanProductEditHistory(ctx, s.productId));
    expect(h).toMatchObject({ revision: 1, reason: null, changedBy: { id: s.t.adminUserId } });
    expect(h!.fields).toEqual([
      { field: "nameEn", oldValue: "General loan", newValue: "General loan 2026" },
      { field: "nameBn", oldValue: null, newValue: "সাধারণ ঋণ" },
    ]);
    const [e] = await s.t.run(({ tx }) => tx.select().from(loanProductEdit));
    expect(e!.device).toBe("test-device");
  });

  it("needs a reason to change any money rule, and stores values exactly (paisa, basis points)", async () => {
    const s = await setup();
    expect(await edit(s, { rate: "13.5" })).toEqual({ ok: false, errors: { reason: "reason_required" } });
    expect(await edit(s, { rate: "13.5", reason: "   " })).toEqual({ ok: false, errors: { reason: "reason_required" } });
    expect(await edit(s, { rate: "13.5", reason: "x".repeat(501) })).toEqual({ ok: false, errors: { reason: "too_long" } });

    const r = await edit(s, {
      rate: "১৩.৫",
      fee: "2",
      lateFine: "",
      maxAmount: "1,50,000",
      chargeLabel: "interest",
      allocation: "principal_first",
      guarantors: "2",
      rebate: "25",
      reason: "  Committee   meeting 1 Nov ",
    });
    expect(r).toMatchObject({ ok: true, changed: true, revision: 1 });
    expect((r as { fields: string[] }).fields.sort()).toEqual(["allocation", "chargeLabel", "fee", "guarantors", "lateFine", "maxAmount", "rate", "rebate"]);

    const [h] = await s.t.run((ctx) => loanProductEditHistory(ctx, s.productId));
    expect(h!.reason).toBe("Committee meeting 1 Nov");
    expect(h!.fields).toEqual([
      { field: "chargeLabel", oldValue: "service_charge", newValue: "interest" },
      { field: "allocation", oldValue: "interest_first", newValue: "principal_first" },
      { field: "guarantors", oldValue: "0", newValue: "2" },
      { field: "rate", oldValue: "1200", newValue: "1350" },
      { field: "maxAmount", oldValue: "10000000", newValue: "15000000" },
      { field: "fee", oldValue: "100", newValue: "200" },
      { field: "lateFine", oldValue: "5000", newValue: null },
      { field: "rebate", oldValue: "0", newValue: "2500" },
    ]);
    const logs = await s.t.run(({ tx }) => tx.select().from(auditLog).where(eq(auditLog.action, "loan.product.edit")));
    expect(logs).toHaveLength(1);
    expect(logs[0]!.after).toMatchObject({ reason: "Committee meeting 1 Nov", revision: 1, fields: { rateBp: 1350, lateFine: null } });
  });

  it("checks the new terms like a new product, and never changes the code", async () => {
    const s = await setup();
    expect(await edit(s, { minAmount: "5000", maxAmount: "100", guarantors: "4", nameEn: "", reason: "r" })).toEqual({
      ok: false,
      errors: { maxAmount: "max_below_min", guarantors: "invalid_guarantors", nameEn: "required" },
    });
    // The input type has no code; a code smuggled in is ignored.
    const r = await edit(s, { nameEn: "Renamed", ...({ code: "XX" } as object) });
    expect(r).toMatchObject({ ok: true, changed: true });
    expect((await s.t.run((ctx) => getLoanProduct(ctx, s.productId)))!.code).toBe("GL");
  });

  it("saves nothing and records nothing when nothing changed", async () => {
    const s = await setup();
    expect(await edit(s, { rate: "12.00", minAmount: "১,০০০", reason: "no-op" })).toEqual({ ok: true, changed: false });
    expect(await s.t.run((ctx) => loanProductEditHistory(ctx, s.productId))).toEqual([]);
    expect((await s.t.run((ctx) => getLoanProduct(ctx, s.productId)))!.revision).toBe(0);
  });

  it("refuses a save from a form that is out of date, and unknown products", async () => {
    const s = await setup();
    expect(await edit(s, { nameEn: "First" })).toMatchObject({ ok: true, revision: 1 });
    expect(await edit(s, { nameEn: "Second", expectedRevision: 0 })).toEqual({ ok: false, errors: {}, form: "stale" });
    expect((await s.t.run((ctx) => getLoanProduct(ctx, s.productId)))!.nameEn).toBe("First");
    const other = { ...s, productId: randomUUID() };
    expect(await s.t.run((ctx) => updateLoanProduct(ctx, other.productId, { expectedRevision: 0 } as EditLoanProductInput, { userId: s.t.adminUserId }))).toEqual({
      ok: false,
      errors: {},
      form: "not_found",
    });
    expect(await s.t.run((ctx) => getLoanProduct(ctx, "not-a-uuid"))).toBeNull();
  });

  it("records switching a product off and on in the same history", async () => {
    const s = await setup();
    await s.t.run((ctx) => setLoanProductActive(ctx, s.productId, false, { userId: s.secretary }));
    await s.t.run((ctx) => setLoanProductActive(ctx, s.productId, true, { userId: s.t.adminUserId }));
    const h = await s.t.run((ctx) => loanProductEditHistory(ctx, s.productId));
    expect(h.map((e) => [e.revision, e.changedBy.id, e.fields])).toEqual([
      [2, s.t.adminUserId, [{ field: "active", oldValue: "false", newValue: "true" }]],
      [1, s.secretary, [{ field: "active", oldValue: "true", newValue: "false" }]],
    ]);
  });
});

describe("editing a loan product: more cases", () => {
  it("adds a late fine where there was none, edits a switched-off product, and keeps a note on a rename", async () => {
    const s = await setup();
    await edit(s, { lateFine: "", reason: "No fines for now" });
    await s.t.run((ctx) => setLoanProductActive(ctx, s.productId, false, { userId: s.t.adminUserId }));
    expect(await edit(s, { lateFine: "৭৫", reason: "Fines back" })).toMatchObject({ ok: true, fields: ["lateFine"] });
    expect(await edit(s, { nameEn: "Small business loan", reason: "Name used in the bylaws" })).toMatchObject({ ok: true, fields: ["nameEn"] });
    const h = await s.t.run((ctx) => loanProductEditHistory(ctx, s.productId));
    expect(h[0]).toMatchObject({ reason: "Name used in the bylaws", fields: [{ field: "nameEn", newValue: "Small business loan" }] });
    expect(h[1]!.fields).toEqual([{ field: "lateFine", oldValue: null, newValue: "7500" }]);
    expect(await s.t.run((ctx) => getLoanProduct(ctx, s.productId))).toMatchObject({ active: false, lateFine: 75_00n });
  });

  it("refuses an unchanged form from an older revision as out of date, not as no change", async () => {
    const s = await setup();
    await edit(s, { nameEn: "Renamed" });
    expect(await edit(s, { expectedRevision: 0 })).toEqual({ ok: false, errors: {}, form: "stale" });
  });

  it("counts a running loan as on older terms only after a money rule changes", async () => {
    const s = await setup();
    const l = (await apply(s, s.members[0])) as { loanId: string };
    await s.t.run((ctx) => approveLoan(ctx, { loanId: l.loanId, userId: s.secretary }));
    await s.t.run((ctx) => disburseLoan(ctx, { loanId: l.loanId, method: "cash", userId: s.t.adminUserId }));
    await edit(s, { nameEn: "Renamed" });
    await s.t.run((ctx) => setLoanProductActive(ctx, s.productId, false, { userId: s.t.adminUserId }));
    expect(await s.t.run((ctx) => getLoanProduct(ctx, s.productId))).toMatchObject({ liveLoans: 1, olderTermsLoans: 0 });
    await edit(s, { rate: "14", reason: "New rate" });
    expect(await s.t.run((ctx) => getLoanProduct(ctx, s.productId))).toMatchObject({ olderTermsLoans: 1 });
  });
});

describe("running loans keep their terms", () => {
  it("leaves paid-out loans and waiting applications exactly as they were; new applications get the new terms", async () => {
    const s = await setup();
    const [a, b, c] = s.members;
    // A is paid out, B is waiting (approved, not yet paid).
    const la = (await apply(s, a)) as { loanId: string };
    await s.t.run((ctx) => approveLoan(ctx, { loanId: la.loanId, userId: s.secretary }));
    await s.t.run((ctx) => disburseLoan(ctx, { loanId: la.loanId, method: "cash", userId: s.t.adminUserId }));
    const lb = (await apply(s, b)) as { loanId: string };
    await s.t.run((ctx) => approveLoan(ctx, { loanId: lb.loanId, userId: s.secretary }));

    const before = await s.t.run((ctx) => getLoan(ctx, la.loanId));
    const scheduleBefore = await s.t.run(({ tx }) => tx.select().from(loanInstallment).where(eq(loanInstallment.loanId, la.loanId)));
    const waitingBefore = await s.t.run((ctx) => getLoan(ctx, lb.loanId));
    expect(await s.t.run((ctx) => getLoanProduct(ctx, s.productId))).toMatchObject({ liveLoans: 1, waiting: 1, olderTermsLoans: 0 });

    const r = await edit(s, {
      method: "declining",
      rate: "20",
      fee: "3",
      lateFine: "100",
      allocation: "principal_first",
      rebate: "50",
      chargeLabel: "interest",
      guarantors: "1",
      reason: "New rates from 1 Nov",
    });
    expect(r).toMatchObject({ ok: true, revision: 1 });

    const after = await s.t.run((ctx) => getLoan(ctx, la.loanId));
    expect(after).toMatchObject({
      method: "flat",
      rateBp: 1200,
      processingFee: before!.processingFee,
      lateFine: 50_00n,
      allocation: "interest_first",
      settlementRebateBp: 0,
      product: { chargeLabel: "service_charge" },
    });
    expect(after!.summary).toEqual(before!.summary);
    expect(await s.t.run(({ tx }) => tx.select().from(loanInstallment).where(eq(loanInstallment.loanId, la.loanId)))).toEqual(scheduleBefore);
    const waitingAfter = await s.t.run((ctx) => getLoan(ctx, lb.loanId));
    expect(waitingAfter).toMatchObject({ method: "flat", rateBp: 1200, processingFee: waitingBefore!.processingFee, lateFine: 50_00n });
    // The waiting one can still be paid out on the terms it was approved with, without the new guarantor rule.
    expect(await s.t.run((ctx) => disburseLoan(ctx, { loanId: lb.loanId, method: "cash", userId: s.t.adminUserId }))).toMatchObject({ ok: true });
    expect((await s.t.run((ctx) => getLoan(ctx, lb.loanId)))!.summary.totalInterest).toBe(2000_00n);

    // A new application gets the new rules: it now needs a guarantor, and is priced on the new terms.
    expect(await apply(s, c)).toEqual({ ok: false, errors: { guarantors: "guarantors_needed" } });
    const lc = (await apply(s, c, { guarantorIds: [a] })) as { loanId: string };
    const fresh = await s.t.run((ctx) => getLoan(ctx, lc.loanId));
    expect(fresh).toMatchObject({ method: "declining", rateBp: 2000, processingFee: 600_00n, lateFine: 100_00n, allocation: "principal_first", settlementRebateBp: 5000, product: { chargeLabel: "interest" } });

    const revs = await s.t.run(({ tx }) => tx.select({ id: loan.id, r: loan.productRevision }).from(loan));
    expect(Object.fromEntries(revs.map((x) => [x.id, x.r]))).toEqual({ [la.loanId]: 0, [lb.loanId]: 0, [lc.loanId]: 1 });
    expect(await s.t.run((ctx) => getLoanProduct(ctx, s.productId))).toMatchObject({ liveLoans: 2, waiting: 1, olderTermsLoans: 2 });
  });

  it("keeps a loan's charge word and product revision frozen in the database", async () => {
    const s = await setup();
    const l = (await apply(s, s.members[0])) as { loanId: string };
    await expect(s.t.run(({ tx }) => tx.update(loan).set({ chargeLabel: "interest" }).where(eq(loan.id, l.loanId)))).rejects.toThrow();
    await expect(
      withTenant(owner.db, s.t.tenantId, ({ tx }) => tx.update(loan).set({ status: "cancelled", productRevision: 9 }).where(eq(loan.id, l.loanId))),
    ).rejects.toMatchObject({ code: "APPEND_ONLY" });
    await expect(
      withTenant(owner.db, s.t.tenantId, ({ tx }) => tx.update(loan).set({ status: "cancelled", chargeLabel: "interest" }).where(eq(loan.id, l.loanId))),
    ).rejects.toMatchObject({ code: "APPEND_ONLY" });
  });

  it("stamps the product's real revision on a new loan, whatever the insert says", async () => {
    const s = await setup();
    await edit(s, { nameEn: "Renamed" });
    const r = (await apply(s, s.members[0])) as { loanId: string };
    const [row] = await s.t.run(({ tx }) => tx.select({ r: loan.productRevision }).from(loan).where(eq(loan.id, r.loanId)));
    expect(row!.r).toBe(1);
  });
});

describe("the database keeps the product history honest", () => {
  it("refuses a product change that doesn't say who made it", async () => {
    const s = await setup();
    await expect(s.t.run(({ tx }) => tx.update(loanProduct).set({ rateBp: 1 }).where(eq(loanProduct.id, s.productId)))).rejects.toMatchObject(code("SM022"));
    await expect(
      withTenant(owner.db, s.t.tenantId, ({ tx }) => tx.update(loanProduct).set({ active: false }).where(eq(loanProduct.id, s.productId))),
    ).rejects.toMatchObject(code("SM022"));
  });

  it("lets the app only read the history, and nobody rewrite it", async () => {
    const s = await setup();
    await edit(s, { nameEn: "Renamed" });
    const [e] = await s.t.run(({ tx }) => tx.select().from(loanProductEdit));
    await expect(s.t.run(({ tx }) => tx.update(loanProductEdit).set({ reason: "x" }).where(eq(loanProductEdit.id, e!.id)))).rejects.toMatchObject(denied);
    await expect(s.t.run(({ tx }) => tx.delete(loanProductEditField))).rejects.toMatchObject(denied);
    await expect(
      s.t.run(({ tx, tenantId }) =>
        tx.insert(loanProductEdit).values({ tenantId, productId: s.productId, revision: 7, changedBy: s.t.adminUserId }),
      ),
    ).rejects.toMatchObject(denied);
    await expect(
      withTenant(owner.db, s.t.tenantId, ({ tx }) => tx.update(loanProductEdit).set({ reason: "x" }).where(eq(loanProductEdit.id, e!.id))),
    ).rejects.toMatchObject({ code: "APPEND_ONLY" });
    await expect(
      withTenant(owner.db, s.t.tenantId, ({ tx }) => tx.delete(loanProductEditField)),
    ).rejects.toMatchObject({ code: "APPEND_ONLY" });
  });

  it("never lets the code change, and decides the revision itself", async () => {
    const s = await setup();
    await expect(s.t.run(({ tx }) => tx.update(loanProduct).set({ code: "XX" }).where(eq(loanProduct.id, s.productId)))).rejects.toMatchObject(denied);
    await expect(
      withTenant(owner.db, s.t.tenantId, async ({ tx }) => {
        await tx.execute(sql`select set_config('app.user_id', ${s.t.adminUserId}, true)`);
        await tx.update(loanProduct).set({ code: "XX" }).where(eq(loanProduct.id, s.productId));
      }),
    ).rejects.toMatchObject({ code: "APPEND_ONLY" });
    await withTenant(owner.db, s.t.tenantId, ({ tx }) => tx.update(loanProduct).set({ revision: 5 }).where(eq(loanProduct.id, s.productId)));
    expect((await s.t.run((ctx) => getLoanProduct(ctx, s.productId)))!.revision).toBe(0);
    const [row] = await s.t.run(({ tx, tenantId }) =>
      tx
        .insert(loanProduct)
        .values({ tenantId, code: "NEW", nameEn: "New", method: "flat", rateBp: 0, frequency: "weekly", minAmount: 1n, maxAmount: 1n, maxInstallments: 1, createdBy: s.t.adminUserId, revision: 9 })
        .returning(),
    );
    expect(row!.revision).toBe(0);
  });

  it("keeps each somiti's product history to itself", async () => {
    const s = await setup();
    await edit(s, { nameEn: "Renamed" });
    const other = await newTenant(DATE);
    expect(await other.run(({ tx }) => tx.select().from(loanProductEdit))).toEqual([]);
    expect(await other.run(({ tx }) => tx.select().from(loanProductEditField))).toEqual([]);
    expect(await other.run((ctx) => loanProductEditHistory(ctx, s.productId))).toEqual([]);
    expect(await other.run((ctx) => getLoanProduct(ctx, s.productId))).toBeNull();
    // And another somiti can't edit it either: it simply isn't there.
    expect(
      await other.run((ctx) => updateLoanProduct(ctx, s.productId, { expectedRevision: 1 } as EditLoanProductInput, { userId: other.adminUserId })),
    ).toMatchObject({ ok: false, form: "not_found" });
  });

  it("tracks every product column the app may update (so a new one can't change unrecorded)", async () => {
    const res = await owner.pool.query<{ column_name: string }>(
      `select column_name from information_schema.column_privileges
        where table_name = 'loan_product' and grantee = 'somiti_app' and privilege_type = 'UPDATE'`,
    );
    const tracked = [
      "active", "allocation", "charge_label", "frequency", "guarantors", "late_fine", "max_amount", "max_installments",
      "method", "min_amount", "name_bn", "name_en", "processing_fee_bp", "rate_bp", "settlement_rebate_bp",
    ];
    expect(res.rows.map((r) => r.column_name).sort()).toEqual(tracked);
    const values: Record<string, string> = {
      active: "false", allocation: "'principal_first'", charge_label: "'interest'", frequency: "'weekly'", guarantors: "3",
      late_fine: "777", max_amount: "99999999", max_installments: "99", method: "'declining'", min_amount: "200",
      name_bn: "'ঋণ'", name_en: "'N'", processing_fee_bp: "9", rate_bp: "1", settlement_rebate_bp: "1",
    };
    const s = await setup();
    let expected = 0;
    for (const col of tracked) {
      await s.t.run(async ({ tx }) => {
        await tx.execute(sql`select set_config('app.user_id', ${s.t.adminUserId}, true)`);
        await tx.execute(sql.raw(`update loan_product set ${col} = ${values[col]} where id = '${s.productId}'`));
      });
      expected++;
      const [row] = await s.t.run(({ tx }) => tx.select({ r: loanProduct.revision }).from(loanProduct).where(eq(loanProduct.id, s.productId)));
      expect(row!.r, col).toBe(expected);
      const fields = await s.t.run(({ tx }) => tx.select({ f: loanProductEditField.field }).from(loanProductEditField));
      expect(fields.map((f) => f.f), col).toContain(col);
    }
  });
});

