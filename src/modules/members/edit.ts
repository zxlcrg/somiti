import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import type { TenantTx } from "@/db/client";
import { appUser, member, memberEdit, memberEditField } from "@/db/schema";
import { recordAudit } from "@/modules/audit/log";
import { nidLookupHash, sealNid } from "./nid";
import { cleanText, validateAdmission, type MemberErrorCode } from "./validation";

/**
 * Editing a member's profile. Only the person's details change: the member
 * number, admission date and every money record stay as they were, and the
 * ledger never refers to these fields, so an edit can't change any balance.
 *
 * The database writes the history (drizzle/0050): who, when, why and the old
 * and new value of every changed field. This module validates, checks that
 * nobody saved in between (the revision), and tells the database who is
 * making the change.
 *
 * Who may edit is decided by the caller (canManageMembers in the server
 * action), as for admission: module functions take no roles.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const MAX_EDIT_REASON = 500;

/** Fields whose change needs a reason: they identify the person, not just reach them. */
export const IDENTITY_FIELDS = ["nameEn", "nameBn", "guardianRelation", "guardianNameEn", "guardianNameBn", "nid", "dateOfBirth"] as const;

/**
 * The whole profile as it should be after the edit: every field is sent, and
 * "" clears a field. (A partial patch would make a renamed or missing form
 * field silently wipe data; here it is a type error instead.) The NID is the
 * exception, because screens never hold it: "" keeps the stored one.
 */
export interface EditMemberInput {
  nameEn: string;
  nameBn: string;
  /** Ignored without a guardian name; "" keeps the stored relation, or father. */
  guardianRelation: "father" | "husband" | "";
  guardianNameEn: string;
  guardianNameBn: string;
  phone: string;
  /** A new NID to replace the stored one. Blank keeps the stored NID. */
  nid: string;
  /** Takes the stored NID off the record (a wrong or someone else's number). */
  removeNid?: boolean;
  dateOfBirth: string;
  address: string;
  /** "" means the somiti default. */
  commLocale: "en" | "bn" | "";
  /** Why; required when an identity field changes. */
  reason?: string;
  /** The member's revision the form was showing. */
  expectedRevision: number;
}

export type EditField = Exclude<keyof EditMemberInput, "expectedRevision" | "removeNid">;
export type EditErrorCode = MemberErrorCode | "reason_required";
export type EditFieldErrors = Partial<Record<EditField, EditErrorCode>>;

export type EditMemberResult =
  | { ok: true; changed: false }
  | { ok: true; changed: true; revision: number; fields: EditField[] }
  | { ok: false; errors: EditFieldErrors; form?: "not_found" | "member_inactive" | "stale" };

type Patch = Partial<
  Pick<
    typeof member.$inferInsert,
    | "nameEn"
    | "nameBn"
    | "guardianRelation"
    | "guardianNameEn"
    | "guardianNameBn"
    | "phone"
    | "nidCipher"
    | "nidHash"
    | "nidLast4"
    | "dateOfBirth"
    | "address"
    | "commLocale"
  >
>;

/**
 * Saves changes to a member's details. Saving the same values again changes
 * nothing and records nothing. Only active members can be edited; an exited
 * or deceased member's record is kept as it was when they left.
 */
export async function updateMember(
  ctx: TenantTx,
  memberId: string,
  input: EditMemberInput,
  actor: { userId: string; device?: string },
): Promise<EditMemberResult> {
  const { tx, tenantId } = ctx;
  if (!UUID.test(actor.userId)) throw new Error("updateMember needs the signed-in user's id");
  if (!UUID.test(memberId)) return { ok: false, errors: {}, form: "not_found" };

  // Lock the row so two saves take turns; the second then sees the new revision.
  const [current] = await tx
    .select()
    .from(member)
    .where(and(eq(member.tenantId, tenantId), eq(member.id, memberId)))
    .for("update");
  if (!current) return { ok: false, errors: {}, form: "not_found" };
  if (current.status !== "active") return { ok: false, errors: {}, form: "member_inactive" };
  if (current.revision !== input.expectedRevision) return { ok: false, errors: {}, form: "stale" };

  const hasGuardianName = !!(input.guardianNameEn.trim() || input.guardianNameBn.trim());
  const parsed = validateAdmission({
    nameEn: input.nameEn,
    nameBn: input.nameBn,
    // A guardian name with no relation chosen keeps the stored relation rather than resetting it;
    // with no guardian name the relation means nothing.
    guardianRelation: hasGuardianName ? input.guardianRelation || current.guardianRelation || undefined : undefined,
    guardianNameEn: input.guardianNameEn,
    guardianNameBn: input.guardianNameBn,
    phone: input.phone,
    nid: input.removeNid ? undefined : input.nid,
    dateOfBirth: input.dateOfBirth,
    address: input.address,
    commLocale: input.commLocale || undefined,
    // Checks the birth date against the real admission date, which an edit can't change.
    admissionDate: current.admissionDate,
  });
  const errors: EditFieldErrors = parsed.ok ? {} : { ...(parsed.errors as EditFieldErrors) };
  delete (errors as Record<string, unknown>).admissionDate;
  delete (errors as Record<string, unknown>).branchId;

  const reason = input.reason?.trim() ?? "";
  if (reason.length > MAX_EDIT_REASON) errors.reason = "too_long";
  if (!parsed.ok) return { ok: false, errors };
  const data = parsed.data;

  const patch: Patch = {};
  const hasGuardian = !!(data.guardianNameEn || data.guardianNameBn);
  const next = {
    nameEn: data.nameEn ?? null,
    nameBn: data.nameBn ?? null,
    guardianRelation: hasGuardian ? (data.guardianRelation ?? "father") : null,
    guardianNameEn: data.guardianNameEn ?? null,
    guardianNameBn: data.guardianNameBn ?? null,
    phone: data.phone,
    dateOfBirth: data.dateOfBirth ?? null,
    address: data.address ?? null,
    commLocale: data.commLocale ?? null,
  } satisfies Patch;
  for (const key of Object.keys(next) as (keyof typeof next)[]) {
    const stored = current[key];
    // Stored text from before cleanText existed counts as unchanged when it cleans to the same.
    const same = next[key] === stored || (typeof stored === "string" && next[key] === (cleanText(stored) || null));
    if (!same) (patch as Record<string, unknown>)[key] = next[key];
  }

  if (input.removeNid) {
    if (current.nidHash) Object.assign(patch, { nidCipher: null, nidHash: null, nidLast4: null });
  } else if (data.nid) {
    const hash = nidLookupHash(tenantId, data.nid);
    if (hash !== current.nidHash) {
      const [dup] = await tx
        .select({ id: member.id })
        .from(member)
        .where(and(eq(member.tenantId, tenantId), eq(member.nidHash, hash), ne(member.id, memberId)));
      if (dup) errors.nid = "duplicate_nid";
      else Object.assign(patch, sealNid(tenantId, data.nid));
    }
  }

  const fields = changedFields(patch);
  if (fields.some((f) => (IDENTITY_FIELDS as readonly string[]).includes(f)) && !reason && !errors.reason) {
    errors.reason = "reason_required";
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  if (fields.length === 0) return { ok: true, changed: false };

  // Who and why, for the database's history trigger; local to this transaction.
  await tx.execute(sql`select set_config('app.user_id', ${actor.userId}, true),
                              set_config('app.edit_reason', ${reason}, true),
                              set_config('app.device', ${actor.device ?? ""}, true)`);
  let saved: { revision: number } | undefined;
  try {
    // A savepoint, so losing a race for the same NID to another member is a form error, not a failed request.
    [saved] = await tx.transaction((sp) =>
      sp
        .update(member)
        .set(patch)
        .where(and(eq(member.tenantId, tenantId), eq(member.id, memberId)))
        .returning({ revision: member.revision }),
    );
  } catch (err) {
    if (isUniqueViolation(err, "member_tenant_nid_hash")) return { ok: false, errors: { nid: "duplicate_nid" } };
    throw err;
  } finally {
    await tx.execute(sql`select set_config('app.user_id', '', true),
                                set_config('app.edit_reason', '', true),
                                set_config('app.device', '', true)`);
  }

  // The audit log keeps the same policy as admission for the NID: whether it changed, never any digits.
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  for (const f of fields) {
    if (f === "nid") {
      before.nid = current.nidHash ? "set" : null;
      after.nid = patch.nidHash ? "changed" : null;
    } else {
      before[f] = current[f as keyof typeof current];
      after[f] = (patch as Record<string, unknown>)[f];
    }
  }
  await recordAudit(ctx, {
    actorUserId: actor.userId,
    action: "member.edit",
    entityType: "member",
    entityId: memberId,
    before: { fields: before },
    after: { fields: after, reason: reason || null, revision: saved!.revision },
    device: actor.device,
  });
  return { ok: true, changed: true, revision: saved!.revision, fields };
}

function isUniqueViolation(err: unknown, constraint: string): boolean {
  let current: unknown = err;
  for (let depth = 0; current && depth < 5; depth++) {
    const e = current as { code?: string; constraint?: string; cause?: unknown };
    if (e.code === "23505") return e.constraint === constraint;
    current = e.cause;
  }
  return false;
}

function changedFields(patch: Patch): EditField[] {
  const out: EditField[] = [];
  for (const key of Object.keys(patch)) {
    if (key === "nidCipher" || key === "nidLast4") continue;
    out.push(key === "nidHash" ? "nid" : (key as EditField));
  }
  return out;
}

/** Column names in the history, mapped to the form's field names. */
const HISTORY_FIELDS = {
  name_en: "nameEn",
  name_bn: "nameBn",
  guardian_relation: "guardianRelation",
  guardian_name_en: "guardianNameEn",
  guardian_name_bn: "guardianNameBn",
  phone: "phone",
  nid: "nid",
  date_of_birth: "dateOfBirth",
  address: "address",
  comm_locale: "commLocale",
  branch_id: "branchId",
} as const;
export type HistoryField = (typeof HISTORY_FIELDS)[keyof typeof HISTORY_FIELDS];

/** Display order of the fields of one edit, as on the form. */
const FIELD_ORDER = Object.values(HISTORY_FIELDS) as string[];

export interface MemberEditView {
  id: string;
  revision: number;
  reason: string | null;
  changedAt: Date;
  changedBy: { id: string; nameEn: string | null; nameBn: string | null };
  fields: { field: HistoryField; oldValue: string | null; newValue: string | null }[];
}

/** A member's saved edits, newest first. */
export async function memberEditHistory(
  { tx, tenantId }: TenantTx,
  memberId: string,
  limit = 50,
): Promise<MemberEditView[]> {
  if (!UUID.test(memberId)) return [];
  const take = Math.max(1, Math.min(Math.trunc(limit) || 50, 200));
  const edits = await tx
    .select({
      id: memberEdit.id,
      revision: memberEdit.revision,
      reason: memberEdit.reason,
      changedAt: memberEdit.changedAt,
      changedById: memberEdit.changedBy,
      nameEn: appUser.nameEn,
      nameBn: appUser.nameBn,
    })
    .from(memberEdit)
    .leftJoin(appUser, and(eq(appUser.tenantId, memberEdit.tenantId), eq(appUser.id, memberEdit.changedBy)))
    .where(and(eq(memberEdit.tenantId, tenantId), eq(memberEdit.memberId, memberId)))
    .orderBy(desc(memberEdit.revision))
    .limit(take);
  if (edits.length === 0) return [];

  const rows = await tx
    .select()
    .from(memberEditField)
    .where(and(eq(memberEditField.tenantId, tenantId), inArray(memberEditField.editId, edits.map((e) => e.id))));
  const byEdit = new Map<string, MemberEditView["fields"]>();
  for (const r of rows) {
    const field = HISTORY_FIELDS[r.field as keyof typeof HISTORY_FIELDS];
    if (!field) continue;
    const list = byEdit.get(r.editId) ?? [];
    list.push({ field, oldValue: r.oldValue, newValue: r.newValue });
    byEdit.set(r.editId, list);
  }
  return edits.map((e) => ({
    id: e.id,
    revision: e.revision,
    reason: e.reason,
    changedAt: e.changedAt,
    changedBy: { id: e.changedById, nameEn: e.nameEn, nameBn: e.nameBn },
    fields: (byEdit.get(e.id) ?? []).sort((a, b) => FIELD_ORDER.indexOf(a.field) - FIELD_ORDER.indexOf(b.field)),
  }));
}
