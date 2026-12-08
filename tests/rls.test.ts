import { addDays } from "../src/lib/dates";
import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "../src/db/client";
import { appUser, loanFine, otpChallenge, savingsFine, tenant, userRole, userSession } from "../src/db/schema";
import { requestCorrection } from "../src/modules/corrections";
import { closeDay } from "../src/modules/dayend";
import { admitMember, approveDeathSettlement, approveExit, buyShares, requestDeathSettlement, requestExit, saveNominees, setMemberPhoto, updateMember } from "../src/modules/members";
import { postEntry, reverseEntry, submitVoucher } from "../src/modules/ledger";
import { applyForLoan, approveLoan, createLoanProduct, disburseLoan, repayLoan, requestWriteOff, rescheduleLoan, setLoanProductActive } from "../src/modules/loans";
import { createProduct, deposit as depositSavings, openAccount, receiveHandover, requestWithdrawal } from "../src/modules/savings";
import { app, deposit, newTenant, owner, type TestTenant } from "./helpers";

/**
 * Tenant isolation. The table list is read from the database, so a table
 * added by a later migration is covered without touching this file.
 */

async function tenantTables(): Promise<string[]> {
  const res = await owner.pool.query<{ table_name: string }>(`
    select table_name from information_schema.columns
     where table_schema = 'public' and column_name = 'tenant_id'
     order by table_name`);
  return res.rows.map((r) => r.table_name);
}

let a: TestTenant;
let b: TestTenant;

beforeAll(async () => {
  a = await newTenant();
  b = await newTenant();
  for (const t of [a, b]) {
    const posted = await t.run((ctx) => postEntry(ctx, deposit(t, 1_000n, { idempotencyKey: `seed-${t.tenantId}` })));
    await t.run((ctx) => reverseEntry(ctx, { entryId: posted.entry.id, reason: "seed", createdBy: t.adminUserId }));
    await t.run(async ({ tx, tenantId }) => {
      const later = sql`now() + interval '1 day'`;
      await tx.insert(otpChallenge).values({ tenantId, userId: t.adminUserId, codeHash: "seed", expiresAt: later });
      await tx.insert(userSession).values({ tenantId, userId: t.adminUserId, tokenHash: `seed-${tenantId}`, expiresAt: later });
    });
    await t.run(async (ctx) => {
      const admitted = await admitMember(ctx, { nameEn: "Seed member", phone: "01711111111" }, { userId: t.adminUserId });
      if (!admitted.ok) throw new Error("seed member");
      await saveNominees(ctx, admitted.member.id, [{ nameEn: "Seed nominee", relation: "spouse", share: "100" }], {
        userId: t.adminUserId,
      });
      const edited = await updateMember(
        ctx,
        admitted.member.id,
        {
          nameEn: "Seed member", nameBn: "", guardianRelation: "", guardianNameEn: "", guardianNameBn: "",
          phone: "01711111111", nid: "", dateOfBirth: "", address: "Seed address", commLocale: "", expectedRevision: 0,
        },
        { userId: t.adminUserId },
      );
      if (!edited.ok || !edited.changed) throw new Error("seed member edit");
      await setMemberPhoto(ctx, admitted.member.id, new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), {
        userId: t.adminUserId,
      });
      await buyShares(
        ctx,
        { memberId: admitted.member.id, shares: 1, method: "cash", idempotencyKey: `seed-shares-${t.tenantId}` },
        { userId: t.adminUserId },
      );
      const v = await submitVoucher(ctx, {
        branchId: t.branchId,
        createdBy: t.adminUserId,
        narration: "Seed voucher",
        lines: [
          { accountId: t.accounts.bank, debit: "10", credit: "" },
          { accountId: t.accounts.cash_in_hand, debit: "", credit: "10" },
        ],
      });
      if (!v.ok) throw new Error("seed voucher");
      const product = await createProduct(ctx, { code: "GS", nameEn: "General savings", frequency: "flexible" }, { userId: t.adminUserId });
      if (!product.ok) throw new Error("seed product");
      const account = await openAccount(ctx, { memberId: admitted.member.id, productId: product.id }, { userId: t.adminUserId });
      if (!account.ok) throw new Error("seed account");
      const paid = await depositSavings(
        ctx,
        { accountId: account.accountId, amount: "50", method: "cash", idempotencyKey: `seed-savings-${t.tenantId}` },
        { userId: t.adminUserId, channel: "office" },
      );
      if (!paid.ok) throw new Error("seed deposit");
      await ctx.tx.insert(savingsFine).values({
        tenantId: t.tenantId,
        accountId: account.accountId,
        amount: 5_00n,
        installments: 1,
        journalEntryId: paid.deposit.journalEntryId,
        businessDate: paid.deposit.businessDate,
        createdBy: t.adminUserId,
      });
      const asked = await requestWithdrawal(
        ctx,
        { accountId: account.accountId, amount: "20", method: "cash", submitKey: `seed-withdrawal-${t.tenantId}` },
        { userId: t.adminUserId },
      );
      if (!asked.ok) throw new Error("seed withdrawal");
      const [collector] = await ctx.tx
        .insert(appUser)
        .values({ tenantId: t.tenantId, nameEn: "Collector", phone: `+8801${Math.floor(Math.random() * 1e9)}` })
        .returning({ id: appUser.id });
      await ctx.tx.insert(userRole).values({ tenantId: t.tenantId, userId: collector!.id, role: "field_collector" });
      const collected = await depositSavings(
        ctx,
        { accountId: account.accountId, amount: "30", method: "cash", idempotencyKey: `seed-round-${t.tenantId}` },
        { userId: collector!.id, channel: "collector" },
      );
      if (!collected.ok) throw new Error("seed collector deposit");
      const handed = await receiveHandover(
        ctx,
        { collectorId: collector!.id, amount: "30", idempotencyKey: `seed-handover-${t.tenantId}` },
        { userId: t.adminUserId },
      );
      if (!handed.ok) throw new Error("seed handover");
      const loanProduct = await createLoanProduct(
        ctx,
        { code: "GL", nameEn: "General loan", method: "flat", rate: "12", frequency: "monthly", minAmount: "100", maxAmount: "1000", maxInstallments: "6" },
        { userId: t.adminUserId },
      );
      if (!loanProduct.ok) throw new Error("seed loan product");
      const productEdited = await setLoanProductActive(ctx, loanProduct.id, false, { userId: t.adminUserId });
      if (!productEdited || !(await setLoanProductActive(ctx, loanProduct.id, true, { userId: t.adminUserId }))) throw new Error("seed product edit");
      const guarantor = await admitMember(ctx, { nameEn: "Seed guarantor", phone: "01733333333" }, { userId: t.adminUserId });
      if (!guarantor.ok) throw new Error("seed guarantor");
      const applied = await applyForLoan(
        ctx,
        {
          memberId: admitted.member.id,
          productId: loanProduct.id,
          amount: "600",
          installments: "6",
          guarantorIds: [guarantor.member.id],
          submitKey: `seed-loan-${t.tenantId}`,
        },
        { userId: t.adminUserId },
      );
      if (!applied.ok) throw new Error("seed loan");
      await approveLoan(ctx, { loanId: applied.loanId, userId: collector!.id });
      const disbursed = await disburseLoan(ctx, { loanId: applied.loanId, method: "bank", userId: t.adminUserId });
      if (!disbursed.ok) throw new Error("seed disbursement");
      const repaid = await repayLoan(
        ctx,
        { loanId: applied.loanId, amount: "100", method: "cash", idempotencyKey: `seed-repay-${t.tenantId}` },
        { userId: t.adminUserId, channel: "office" },
      );
      if (!repaid.ok) throw new Error("seed repayment");
      const [today] = await ctx.tx.select({ d: tenant.businessDate }).from(tenant).where(eq(tenant.id, t.tenantId));
      const moved = await rescheduleLoan(
        ctx,
        { loanId: applied.loanId, installments: "3", firstDueOn: addDays(today!.d, 30), reason: "Seed reschedule" },
        { userId: t.adminUserId },
      );
      if (!moved.ok) throw new Error("seed reschedule");
      const writeOff = await requestWriteOff(ctx, { loanId: applied.loanId, reason: "Seed write-off", submitKey: `seed-write-off-${t.tenantId}` }, { userId: t.adminUserId });
      if (!writeOff.ok) throw new Error("seed write-off");
      const extraShares = await buyShares(
        ctx,
        { memberId: admitted.member.id, shares: 1, method: "cash", idempotencyKey: `seed-correct-shares-${t.tenantId}` },
        { userId: t.adminUserId },
      );
      if (!extraShares.ok) throw new Error("seed shares to correct");
      const correction = await requestCorrection(
        ctx,
        { entryId: extraShares.purchase.journalEntryId, reason: "Seed correction", submitKey: `seed-correction-${t.tenantId}` },
        { userId: t.adminUserId },
      );
      if (!correction.ok) throw new Error("seed correction");
      await ctx.tx.insert(loanFine).values({ tenantId: t.tenantId, loanId: applied.loanId, seq: 1, repaymentId: repaid.repayment.id, amount: 0n, waived: true });
      const leaver = await admitMember(ctx, { nameEn: "Seed leaver", phone: "01722222222" }, { userId: t.adminUserId });
      if (!leaver.ok) throw new Error("seed leaver");
      await buyShares(
        ctx,
        { memberId: leaver.member.id, shares: 1, method: "cash", idempotencyKey: `seed-leaver-shares-${t.tenantId}` },
        { userId: t.adminUserId },
      );
      const exitAsked = await requestExit(
        ctx,
        { memberId: leaver.member.id, reason: "Seed exit", method: "cash", submitKey: `seed-exit-${t.tenantId}` },
        { userId: t.adminUserId },
      );
      if (!exitAsked.ok) throw new Error("seed exit");
      const exited = await approveExit(ctx, { exitId: exitAsked.exitId, userId: collector!.id });
      if (!exited.ok) throw new Error("seed exit approval");
      const departed = await admitMember(ctx, { nameEn: "Seed deceased", phone: "01744444444" }, { userId: t.adminUserId });
      if (!departed.ok) throw new Error("seed deceased");
      await buyShares(
        ctx,
        { memberId: departed.member.id, shares: 1, method: "cash", idempotencyKey: `seed-deceased-shares-${t.tenantId}` },
        { userId: t.adminUserId },
      );
      const heirsSaved = await saveNominees(ctx, departed.member.id, [{ nameEn: "Seed nominee", relation: "spouse", share: "100" }], { userId: t.adminUserId });
      if (!heirsSaved.ok) throw new Error("seed death nominee");
      const deathAsked = await requestDeathSettlement(
        ctx,
        {
          memberId: departed.member.id,
          dateOfDeath: (await ctx.tx.select({ d: tenant.businessDate }).from(tenant).where(eq(tenant.id, t.tenantId)))[0]!.d,
          proofKind: "death_certificate",
          payeeSource: "nominees",
          recoverLoans: true,
          payees: heirsSaved.nominees.map((n) => ({ nomineeId: n.id, method: "cash" })),
          submitKey: `seed-death-${t.tenantId}`,
        },
        { userId: t.adminUserId },
      );
      if (!deathAsked.ok) throw new Error("seed death settlement");
      const settled = await approveDeathSettlement(ctx, { settlementId: deathAsked.settlementId, userId: collector!.id });
      if (!settled.ok) throw new Error("seed death approval");
      const [day] = await ctx.tx.select({ d: tenant.businessDate }).from(tenant).where(eq(tenant.id, t.tenantId));
      const closed = await closeDay(ctx, { date: day!.d, pieces: {}, note: "Seed close" }, { userId: t.adminUserId });
      if (!closed.ok) throw new Error("seed day close");
    });
  }
});

describe("row-level security", () => {
  it("is enabled and forced, with a policy, on every table that has tenant_id", async () => {
    const tables = [...(await tenantTables()), "tenant"];
    expect(tables.length).toBeGreaterThanOrEqual(11);
    const res = await owner.pool.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean; policies: number }>(
      `select c.relname, c.relrowsecurity, c.relforcerowsecurity,
              (select count(*)::int from pg_policy p where p.polrelid = c.oid) as policies
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname = any($1)`,
      [tables],
    );
    expect(res.rows).toHaveLength(tables.length);
    for (const row of res.rows) {
      expect(row, row.relname).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true });
      expect(row.policies, row.relname).toBeGreaterThan(0);
    }
  });

  it("connects the app as a role that cannot bypass RLS and owns nothing", async () => {
    const role = await app.pool.query(
      "select rolsuper, rolbypassrls from pg_roles where rolname = current_user",
    );
    expect(role.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
    const owned = await app.pool.query(
      "select count(*)::int as n from pg_class where relowner = (select oid from pg_roles where rolname = current_user)",
    );
    expect(owned.rows[0].n).toBe(0);
  });

  it("shows tenant A none of tenant B's rows, on every table", async () => {
    const tables = await tenantTables();
    for (const table of tables) {
      const own = await a.run(({ tx }) =>
        tx.execute<{ n: number }>(sql`select count(*)::int as n from ${sql.identifier(table)}`),
      );
      const other = await a.run(({ tx }) =>
        tx.execute<{ n: number }>(
          sql`select count(*)::int as n from ${sql.identifier(table)} where tenant_id = ${b.tenantId}`,
        ),
      );
      expect(own.rows[0]!.n, `${table}: tenant A sees its own rows`).toBeGreaterThan(0);
      expect(other.rows[0]!.n, `${table}: tenant A sees tenant B`).toBe(0);
    }
    const tenants = await a.run(({ tx }) => tx.execute<{ id: string }>(sql`select id from tenant`));
    expect(tenants.rows.map((r) => r.id)).toEqual([a.tenantId]);
  });

  it("shows nothing at all when no tenant is set", async () => {
    for (const table of [...(await tenantTables()), "tenant"]) {
      const res = await app.pool.query(`select count(*)::int as n from ${table}`);
      expect(res.rows[0].n, table).toBe(0);
    }
  });

  it("refuses writes into another tenant", async () => {
    const err = await a
      .run(({ tx }) =>
        tx.execute(sql`insert into branch (tenant_id, code, name_en) values (${b.tenantId}, 'X', 'Intruder')`),
      )
      .catch((e: unknown) => e);
    expect(String((err as { cause?: Error }).cause?.message ?? err)).toMatch(/row-level security/);
  });

  it("refuses to post into tenant B using tenant B's accounts from tenant A's session", async () => {
    const err = await a
      .run((ctx) =>
        postEntry(ctx, {
          ...deposit(b, 100n),
          branchId: a.branchId,
          createdBy: a.adminUserId,
        }),
      )
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "ACCOUNT_NOT_POSTABLE" });
  });

  it("cannot update or delete another tenant's rows", async () => {
    const res = await a.run(({ tx }) =>
      tx.execute(sql`update branch set name_en = 'Hijacked' where tenant_id = ${b.tenantId}`),
    );
    expect(res.rowCount).toBe(0);
    const check = await b.run(({ tx }) => tx.execute<{ name_en: string }>(sql`select name_en from branch`));
    expect(check.rows.map((r) => r.name_en)).toEqual(["Main"]);
  });

  it("rejects a malformed tenant id before touching the database", async () => {
    await expect(withTenant(app.db, "'; drop table tenant; --", async () => 1)).rejects.toThrow(/Invalid tenant id/);
  });
});
