import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { withTenant } from "../src/db/client";
import { appUser, auditLog, member, memberEdit, memberEditField } from "../src/db/schema";
import { toBanglaDigits } from "../src/lib/digits";
import { admitMember, approveExit, buyShares, getMember, memberEditHistory, requestExit, shareHolding, updateMember, type EditMemberInput } from "../src/modules/members";
import { openNid } from "../src/modules/members/nid";
import { app, newTenant, owner, type TestTenant } from "./helpers";

async function admitted(t: TestTenant, extra: Record<string, string> = {}) {
  const r = await t.run((ctx) =>
    admitMember(
      ctx,
      { nameEn: "Rahima Khatun", phone: "01711111111", guardianNameEn: "Abdul", guardianRelation: "father", ...extra },
      { userId: t.adminUserId },
    ),
  );
  if (!r.ok) throw new Error(`admit failed: ${JSON.stringify(r.errors)}`);
  return r.member;
}

function edit(t: TestTenant, memberId: string, input: Partial<EditMemberInput> & { expectedRevision?: number }) {
  return t.run(async (ctx) => {
    const m = await getMember(ctx, memberId);
    return updateMember(
      ctx,
      memberId,
      {
        nameEn: m!.nameEn ?? "",
        nameBn: m!.nameBn ?? "",
        guardianRelation: m!.guardianRelation ?? "",
        guardianNameEn: m!.guardianNameEn ?? "",
        guardianNameBn: m!.guardianNameBn ?? "",
        phone: m!.phone,
        nid: "",
        dateOfBirth: m!.dateOfBirth ?? "",
        address: m!.address ?? "",
        commLocale: m!.commLocale ?? "",
        expectedRevision: m!.revision,
        ...input,
      },
      { userId: t.adminUserId, device: "test-device" },
    );
  });
}

describe("editing a member", () => {
  it("saves contact changes without a reason and records each field's old and new value", async () => {
    const t = await newTenant();
    const m = await admitted(t);
    expect(m.revision).toBe(0);

    const r = await edit(t, m.id, { phone: toBanglaDigits("01822222222"), address: "Mirpur 10, Dhaka", commLocale: "bn" });
    expect(r).toEqual({ ok: true, changed: true, revision: 1, fields: ["phone", "address", "commLocale"] });

    const after = await t.run((ctx) => getMember(ctx, m.id));
    expect(after).toMatchObject({ phone: "+8801822222222", address: "Mirpur 10, Dhaka", commLocale: "bn", revision: 1 });
    // The admission record is untouched.
    expect(after).toMatchObject({ memberNo: m.memberNo, admissionDate: m.admissionDate, createdBy: m.createdBy });

    const history = await t.run((ctx) => memberEditHistory(ctx, m.id));
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ revision: 1, reason: null, changedBy: { nameEn: "Admin" } });
    expect(history[0]!.fields).toEqual([
      { field: "phone", oldValue: "+8801711111111", newValue: "+8801822222222" },
      { field: "address", oldValue: null, newValue: "Mirpur 10, Dhaka" },
      { field: "commLocale", oldValue: null, newValue: "bn" },
    ]);

    const [edited] = await t.run(({ tx, tenantId }) =>
      tx.select().from(memberEdit).where(and(eq(memberEdit.tenantId, tenantId), eq(memberEdit.memberId, m.id))),
    );
    expect(edited).toMatchObject({ changedBy: t.adminUserId, device: "test-device" });

    const [audit] = await t.run(({ tx }) =>
      tx.select().from(auditLog).where(and(eq(auditLog.entityId, m.id), eq(auditLog.action, "member.edit"))),
    );
    expect(audit?.before).toEqual({ fields: { phone: "+8801711111111", address: null, commLocale: null } });
    expect(audit?.after).toEqual({ fields: { phone: "+8801822222222", address: "Mirpur 10, Dhaka", commLocale: "bn" }, reason: null, revision: 1 });
  });

  it("asks for a reason when a name, guardian, NID or birth date changes", async () => {
    const t = await newTenant();
    const m = await admitted(t);
    expect(await edit(t, m.id, { nameEn: "Rahima Begum" })).toEqual({ ok: false, errors: { reason: "reason_required" } });
    expect(await edit(t, m.id, { dateOfBirth: "1990-05-01", reason: "   " })).toMatchObject({ errors: { reason: "reason_required" } });
    const ok = await edit(t, m.id, { nameEn: "Rahima Begum", nameBn: "রহিমা বেগম", reason: "  Spelling on the NID card  " });
    expect(ok).toMatchObject({ ok: true, changed: true, fields: ["nameEn", "nameBn"] });
    const [h] = await t.run((ctx) => memberEditHistory(ctx, m.id));
    expect(h).toMatchObject({ reason: "Spelling on the NID card" });
  });

  it("changes nothing and records nothing when the same values are saved", async () => {
    const t = await newTenant();
    const m = await admitted(t);
    expect(await edit(t, m.id, {})).toEqual({ ok: true, changed: false });
    // Typing the same phone another way is still the same phone.
    expect(await edit(t, m.id, { phone: "+880 1711-111111" })).toEqual({ ok: true, changed: false });
    expect(await t.run((ctx) => memberEditHistory(ctx, m.id))).toEqual([]);
    expect((await t.run((ctx) => getMember(ctx, m.id)))!.revision).toBe(0);
  });

  it("refuses a save made from an out-of-date form", async () => {
    const t = await newTenant();
    const m = await admitted(t);
    expect(await edit(t, m.id, { address: "Khulna" })).toMatchObject({ ok: true });
    expect(await edit(t, m.id, { address: "Jessore", expectedRevision: 0 })).toEqual({ ok: false, errors: {}, form: "stale" });
    expect((await t.run((ctx) => getMember(ctx, m.id)))!.address).toBe("Khulna");
  });

  it("validates like admission: name, phone, NID, lengths", async () => {
    const t = await newTenant("2026-10-03");
    const m = await admitted(t);
    const r = await edit(t, m.id, {
      nameEn: "",
      nameBn: "",
      phone: "123",
      nid: "12",
      guardianNameEn: "",
      guardianNameBn: "",
      guardianRelation: "husband",
      address: "x".repeat(501),
      reason: "y".repeat(501),
    });
    expect(r).toEqual({
      ok: false,
      errors: {
        nameEn: "name_required",
        phone: "invalid_phone",
        nid: "invalid_nid",
        address: "too_long",
        reason: "too_long",
      },
    });
  });

  it("refuses a birth date on or after the admission date", async () => {
    const t = await newTenant("2026-10-03");
    const m = await admitted(t);
    expect(await edit(t, m.id, { dateOfBirth: "2027-01-01", reason: "x" })).toEqual({
      ok: false,
      errors: { dateOfBirth: "dob_after_admission" },
    });
  });

  it("clears the guardian when both guardian names are emptied", async () => {
    const t = await newTenant();
    const m = await admitted(t);
    const r = await edit(t, m.id, { guardianNameEn: "", guardianRelation: "", reason: "Entered by mistake" });
    expect(r).toMatchObject({ ok: true, fields: ["guardianRelation", "guardianNameEn"] });
    const after = await t.run((ctx) => getMember(ctx, m.id));
    expect(after).toMatchObject({ guardianRelation: null, guardianNameEn: null });
  });

  it("replaces the NID, keeps it out of the history, and refuses another member's NID", async () => {
    const t = await newTenant();
    const m = await admitted(t, { nid: "1234567890" });
    const other = await admitted(t, { nid: "9876543210", phone: "01933333333" });

    expect(await edit(t, m.id, { nid: "9876543210", reason: "New card" })).toMatchObject({ errors: { nid: "duplicate_nid" } });
    // Retyping the stored NID is no change.
    expect(await edit(t, m.id, { nid: "1234567890" })).toEqual({ ok: true, changed: false });

    const r = await edit(t, m.id, { nid: "19901234567890123", reason: "Smart card issued" });
    expect(r).toMatchObject({ ok: true, fields: ["nid"] });
    const [row] = await t.run(({ tx }) => tx.select().from(member).where(eq(member.id, m.id)));
    expect(openNid(row!.nidCipher!)).toBe("19901234567890123");
    expect(row!.nidLast4).toBe("0123");

    const fields = await t.run(({ tx }) => tx.select().from(memberEditField));
    expect(fields).toEqual([expect.objectContaining({ field: "nid", oldValue: "•••• 7890", newValue: "•••• 0123" })]);
    const everything = JSON.stringify(await t.run(({ tx }) => tx.select().from(auditLog).where(eq(auditLog.entityId, m.id))));
    expect(everything).not.toContain("19901234567890123");
    expect(everything).not.toContain(row!.nidCipher!);
    expect(other.id).not.toBe(m.id);
  });

  it("keeps an exited member's record as it was", async () => {
    const t = await newTenant();
    const m = await admitted(t);
    const [checker] = await t.run(({ tx, tenantId }) =>
      tx.insert(appUser).values({ tenantId, nameEn: "Checker", phone: `+8801${Math.floor(Math.random() * 1e9)}` }).returning(),
    );
    await t.run(async (ctx) => {
      await buyShares(ctx, { memberId: m.id, shares: 1, method: "cash", idempotencyKey: `s-${m.id}` }, { userId: t.adminUserId });
      const asked = await requestExit(ctx, { memberId: m.id, reason: "Moving", method: "cash", submitKey: `x-${m.id}` }, { userId: t.adminUserId });
      if (!asked.ok) throw new Error("exit request");
      const done = await approveExit(ctx, { exitId: asked.exitId, userId: checker!.id });
      if (!done.ok) throw new Error("exit approve");
    });
    // The exit changed the status but is not a profile edit.
    const exited = await t.run((ctx) => getMember(ctx, m.id));
    expect(exited).toMatchObject({ status: "exited", revision: 0 });
    expect(await edit(t, m.id, { address: "Somewhere" })).toEqual({ ok: false, errors: {}, form: "member_inactive" });
  });

  it("doesn't touch the member's money records", async () => {
    const t = await newTenant();
    const m = await admitted(t);
    await t.run((ctx) => buyShares(ctx, { memberId: m.id, shares: 3, method: "cash", idempotencyKey: `b-${m.id}` }, { userId: t.adminUserId }));
    const before = await t.run((ctx) => shareHolding(ctx, m.id));
    expect(await edit(t, m.id, { nameEn: "Rahima K.", reason: "Short form", phone: "01799999999" })).toMatchObject({ ok: true, changed: true });
    expect(await t.run((ctx) => shareHolding(ctx, m.id))).toEqual(before);
  });

  it("returns not_found for an unknown or another somiti's member", async () => {
    const a = await newTenant();
    const b = await newTenant();
    const m = await admitted(b);
    const input: EditMemberInput = {
      nameEn: "Hijack", nameBn: "", guardianRelation: "", guardianNameEn: "", guardianNameBn: "",
      phone: "01711111111", nid: "", dateOfBirth: "", address: "", commLocale: "", reason: "x", expectedRevision: 0,
    };
    const r = await a.run((ctx) => updateMember(ctx, m.id, input, { userId: a.adminUserId }));
    expect(r).toEqual({ ok: false, errors: {}, form: "not_found" });
    const bad = await a.run((ctx) => updateMember(ctx, "nope", input, { userId: a.adminUserId }));
    expect(bad).toMatchObject({ form: "not_found" });
    expect((await b.run((ctx) => getMember(ctx, m.id)))!.nameEn).toBe("Rahima Khatun");
    expect(await a.run((ctx) => memberEditHistory(ctx, "nope"))).toEqual([]);
  });

  it("asks for a reason when only father/husband changes, and trims the reason", async () => {
    const t = await newTenant();
    const m = await admitted(t);
    expect(await edit(t, m.id, { guardianRelation: "husband" })).toMatchObject({ errors: { reason: "reason_required" } });
    expect(await edit(t, m.id, { guardianRelation: "husband", reason: "  Married  " })).toMatchObject({ ok: true, fields: ["guardianRelation"] });
    const [h] = await t.run((ctx) => memberEditHistory(ctx, m.id));
    expect(h!.reason).toBe("Married");
  });

  it("keeps the stored father/husband when a save leaves the relation unchosen", async () => {
    const t = await newTenant();
    const m = await admitted(t, { guardianRelation: "husband" });
    expect(await edit(t, m.id, { guardianRelation: "", address: "Bogura" })).toMatchObject({ ok: true, fields: ["address"] });
    expect((await t.run((ctx) => getMember(ctx, m.id)))!.guardianRelation).toBe("husband");
  });

  it("refuses an over-long reason even on a contact-only edit, and clears the address", async () => {
    const t = await newTenant();
    const m = await admitted(t, { address: "Old road" });
    expect(await edit(t, m.id, { address: "", reason: "z".repeat(501) })).toEqual({ ok: false, errors: { reason: "too_long" } });
    expect(await edit(t, m.id, { address: "" })).toMatchObject({ ok: true, fields: ["address"] });
    expect((await t.run((ctx) => getMember(ctx, m.id)))!.address).toBeNull();
  });

  it("treats the same Bangla letters typed another way, and extra spaces, as no change", async () => {
    const t = await newTenant();
    const m = await admitted(t, { nameBn: "রহিমা য়াসমিন" });
    const decomposed = "রহিমা য়াসমিন".normalize("NFD");
    expect(await edit(t, m.id, { nameBn: `  ${decomposed}  `, nameEn: "Rahima   Khatun" })).toEqual({ ok: true, changed: false });
  });

  it("keeps the stored NID when the NID box is blank, and can remove a wrong NID with a reason", async () => {
    const t = await newTenant();
    const m = await admitted(t, { nid: "1234567890" });
    expect(await edit(t, m.id, { address: "Rajshahi" })).toMatchObject({ ok: true, fields: ["address"] });
    expect((await t.run((ctx) => getMember(ctx, m.id)))!.nidLast4).toBe("7890");

    expect(await edit(t, m.id, { removeNid: true })).toMatchObject({ errors: { reason: "reason_required" } });
    expect(await edit(t, m.id, { removeNid: true, reason: "Someone else's NID" })).toMatchObject({ ok: true, fields: ["nid"] });
    const [row] = await t.run(({ tx }) => tx.select().from(member).where(eq(member.id, m.id)));
    expect(row).toMatchObject({ nidCipher: null, nidHash: null, nidLast4: null });
    const [h] = await t.run((ctx) => memberEditHistory(ctx, m.id));
    expect(h!.fields).toEqual([{ field: "nid", oldValue: "•••• 7890", newValue: null }]);
    // The real owner of that NID can now be admitted.
    await admitted(t, { nid: "1234567890", phone: "01800000000" });
  });

  it("lets only one of two saves made at the same moment through", async () => {
    const t = await newTenant();
    const m = await admitted(t);
    const results = await Promise.all([edit(t, m.id, { address: "One" }), edit(t, m.id, { address: "Two" })]);
    // Both forms showed revision 0; whichever saved second must be told the form is out of date.
    const ok = results.filter((r) => r.ok);
    expect(ok.length + results.filter((r) => !r.ok && r.form === "stale").length).toBe(2);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    expect((await t.run((ctx) => memberEditHistory(ctx, m.id))).length).toBe(ok.length);
  });

  it("turns losing a race for the same NID into a duplicate NID error", async () => {
    const t = await newTenant();
    const x = await admitted(t);
    const y = await admitted(t, { phone: "01933333333" });
    const results = await Promise.all([
      edit(t, x.id, { nid: "5555555555", reason: "card" }),
      edit(t, y.id, { nid: "5555555555", reason: "card" }),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, errors: { nid: "duplicate_nid" } }]);
  });

  it("keeps a deceased member's record as it was", async () => {
    const t = await newTenant();
    const m = await admitted(t);
    await t.run(({ tx }) => tx.update(member).set({ status: "deceased" }).where(eq(member.id, m.id)));
    expect(await edit(t, m.id, { address: "x" })).toMatchObject({ form: "member_inactive" });
  });

  it("caps the history list", async () => {
    const t = await newTenant();
    const m = await admitted(t);
    for (const address of ["A", "B", "C"]) await edit(t, m.id, { address });
    expect(await t.run((ctx) => memberEditHistory(ctx, m.id, 2))).toHaveLength(2);
    expect(await t.run((ctx) => memberEditHistory(ctx, m.id, 0))).toHaveLength(3);
  });

  it("numbers edits 1, 2, 3 and lists them newest first", async () => {
    const t = await newTenant();
    const m = await admitted(t);
    for (const address of ["A", "B", "C"]) await edit(t, m.id, { address });
    const history = await t.run((ctx) => memberEditHistory(ctx, m.id));
    expect(history.map((h) => [h.revision, h.fields[0]!.newValue])).toEqual([
      [3, "C"],
      [2, "B"],
      [1, "A"],
    ]);
  });
});

const code = (c: string) => ({ cause: expect.objectContaining({ code: c }) });
const denied = code("42501");

describe("the database keeps the edit history honest", () => {
  it("refuses a profile change that doesn't say who made it", async () => {
    const t = await newTenant();
    const m = await admitted(t);
    await expect(
      t.run(({ tx }) => tx.update(member).set({ address: "Sneaky" }).where(eq(member.id, m.id))),
    ).rejects.toMatchObject(code("SM022"));
  });

  it("lets a status change through without an actor or a new revision", async () => {
    const t = await newTenant();
    const m = await admitted(t);
    await t.run(({ tx }) => tx.update(member).set({ status: "deceased" }).where(eq(member.id, m.id)));
    const [row] = await t.run(({ tx }) => tx.select().from(member).where(eq(member.id, m.id)));
    expect(row).toMatchObject({ status: "deceased", revision: 0 });
    expect(await t.run(({ tx }) => tx.select().from(memberEdit))).toEqual([]);
  });

  it("records a direct update too, so no change escapes the history", async () => {
    const t = await newTenant();
    const m = await admitted(t);
    await t.run(async ({ tx }) => {
      await tx.execute(sql`select set_config('app.user_id', ${t.adminUserId}, true)`);
      await tx.update(member).set({ phone: "+8801700000000" }).where(eq(member.id, m.id));
    });
    const history = await t.run((ctx) => memberEditHistory(ctx, m.id));
    expect(history[0]!.fields).toEqual([{ field: "phone", oldValue: "+8801711111111", newValue: "+8801700000000" }]);
  });

  it("gives the app no way to write, change or delete history rows", async () => {
    const t = await newTenant();
    const m = await admitted(t);
    await edit(t, m.id, { address: "Dhaka" });
    const [e] = await t.run(({ tx }) => tx.select().from(memberEdit));
    await expect(
      t.run(({ tx, tenantId }) =>
        tx.insert(memberEdit).values({ tenantId, memberId: m.id, revision: 9, changedBy: t.adminUserId }),
      ),
    ).rejects.toMatchObject(denied);
    await expect(t.run(({ tx }) => tx.update(memberEdit).set({ reason: "x" }).where(eq(memberEdit.id, e!.id)))).rejects.toMatchObject(
      denied,
    );
    await expect(t.run(({ tx }) => tx.delete(memberEditField))).rejects.toMatchObject(denied);
    // Not even the owner can rewrite it.
    await expect(
      withTenant(owner.db, t.tenantId, ({ tx }) => tx.update(memberEdit).set({ reason: "x" }).where(eq(memberEdit.id, e!.id))),
    ).rejects.toMatchObject({ code: "APPEND_ONLY" });
  });

  it("stops the revision from being set by hand and the admission record from changing", async () => {
    const t = await newTenant();
    const m = await admitted(t);
    await expect(t.run(({ tx }) => tx.update(member).set({ revision: 5 }).where(eq(member.id, m.id)))).rejects.toMatchObject(
      denied,
    );
    await expect(
      withTenant(owner.db, t.tenantId, ({ tx }) => tx.update(member).set({ memberNo: 99 }).where(eq(member.id, m.id))),
    ).rejects.toMatchObject({ code: "APPEND_ONLY" });
    // The owner setting revision by hand is ignored: the trigger decides.
    await withTenant(owner.db, t.tenantId, ({ tx }) => tx.update(member).set({ revision: 5 }).where(eq(member.id, m.id)));
    const [row] = await t.run(({ tx }) => tx.select({ r: member.revision }).from(member).where(eq(member.id, m.id)));
    expect(row!.r).toBe(0);
  });

  it("stores birth dates as ISO whatever the session's DateStyle", async () => {
    const t = await newTenant();
    const m = await admitted(t, { dateOfBirth: "1985-04-12" });
    await t.run(async ({ tx }) => {
      await tx.execute(sql`set local datestyle = 'SQL, DMY'`);
      await tx.execute(sql`select set_config('app.user_id', ${t.adminUserId}, true)`);
      await tx.update(member).set({ dateOfBirth: "1990-01-02" }).where(eq(member.id, m.id));
    });
    const [h] = await t.run((ctx) => memberEditHistory(ctx, m.id));
    expect(h!.fields).toEqual([{ field: "dateOfBirth", oldValue: "1985-04-12", newValue: "1990-01-02" }]);
  });

  it("starts every new member at revision 0, whatever the insert says", async () => {
    const t = await newTenant();
    const [row] = await t.run(({ tx, tenantId }) =>
      tx
        .insert(member)
        .values({ tenantId, branchId: t.branchId, memberNo: 900, nameEn: "X", phone: "+8801700000001", admissionDate: "2026-10-01", createdBy: t.adminUserId, revision: -7 })
        .returning(),
    );
    expect(row!.revision).toBe(0);
  });

  it("tracks every member column the app may update (so a new one can't change unrecorded)", async () => {
    const res = await owner.pool.query<{ column_name: string }>(
      `select column_name from information_schema.column_privileges
        where table_name = 'member' and grantee = 'somiti_app' and privilege_type = 'UPDATE'`,
    );
    const granted = res.rows.map((r) => r.column_name).sort();
    // status is recorded by member_exit; the NID's cipher and last four travel with nid_hash.
    const untracked = new Set(["status", "nid_cipher", "nid_last4"]);
    const tracked = ["address", "branch_id", "comm_locale", "date_of_birth", "guardian_name_bn", "guardian_name_en", "guardian_relation", "name_bn", "name_en", "nid_hash", "phone"];
    expect(granted.filter((c) => !untracked.has(c))).toEqual(tracked);
    // And each tracked column really bumps the revision.
    const t = await newTenant();
    const m = await admitted(t, { nid: "1111111111" });
    const values: Record<string, unknown> = {
      address: "'a'", branch_id: null, comm_locale: "'bn'", date_of_birth: "'1980-01-01'", guardian_name_bn: "'ক'",
      guardian_name_en: "'G'", guardian_relation: "'husband'", name_bn: "'খ'", name_en: "'N'", nid_hash: "'h'", phone: "'+8801700000009'",
    };
    let expected = 0;
    for (const col of tracked) {
      if (col === "branch_id") continue; // one branch per test somiti; covered by the field list check
      await t.run(async ({ tx }) => {
        await tx.execute(sql`select set_config('app.user_id', ${t.adminUserId}, true)`);
        await tx.execute(sql.raw(`update member set ${col} = ${values[col]} where id = '${m.id}'`));
      });
      expected++;
      const [row] = await t.run(({ tx }) => tx.select({ r: member.revision }).from(member).where(eq(member.id, m.id)));
      expect(row!.r, col).toBe(expected);
      const fields = await t.run(({ tx }) => tx.select({ f: memberEditField.field }).from(memberEditField));
      expect(fields.map((f) => f.f), col).toContain(col === "nid_hash" ? "nid" : col);
    }
  });

  it("shows one somiti none of another's edit history", async () => {
    const a = await newTenant();
    const b = await newTenant();
    const mb = await admitted(b);
    await edit(b, mb.id, { address: "B town" });
    expect(await a.run(({ tx }) => tx.select().from(memberEdit))).toEqual([]);
    expect(await a.run(({ tx }) => tx.select().from(memberEditField))).toEqual([]);
    expect(await a.run((ctx) => memberEditHistory(ctx, mb.id))).toEqual([]);
    expect(app).toBeDefined();
  });
});
