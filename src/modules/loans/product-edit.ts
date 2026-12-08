import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { TenantTx } from "@/db/client";
import { appUser, loanProduct, loanProductEdit, loanProductEditField } from "@/db/schema";
import { recordAudit } from "@/modules/audit/log";
import { checkLoanProductForm, clearEditActor, listLoanProducts, setEditActor, type LoanProductErrors, type LoanProductForm, type LoanProductView } from "./products";

/**
 * Editing a loan product. A product is the rule book for *new* loans: every
 * term a loan needs (method, rate, rhythm, fee, allocation, late fine, rebate,
 * charge word) is copied onto the loan when the member applies, and the
 * database keeps those copies frozen. So an edit here changes what the next
 * application gets and never moves a running loan or a waiting application.
 *
 * The code never changes: it is printed on loan cards and in the books.
 *
 * The database writes the history (drizzle/0052): who, when, why, and the old
 * and new value of every changed term. This module validates, checks that
 * nobody saved in between (the revision), and tells the database who is
 * making the change. Who may edit is decided by the caller
 * (canManageLoanProducts in the server action).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const MAX_PRODUCT_EDIT_REASON = 500;

/** Editable fields; everything but the names is a money rule and needs a reason to change. */
export const PRODUCT_EDIT_FIELDS = [
  "nameEn",
  "nameBn",
  "method",
  "frequency",
  "chargeLabel",
  "allocation",
  "guarantors",
  "rate",
  "minAmount",
  "maxAmount",
  "maxInstallments",
  "fee",
  "lateFine",
  "rebate",
] as const;
export type ProductEditField = (typeof PRODUCT_EDIT_FIELDS)[number];
export const NAME_FIELDS: ReadonlySet<ProductEditField> = new Set(["nameEn", "nameBn"]);

export interface EditLoanProductInput extends Omit<LoanProductForm, "code"> {
  /** Why; required when any term other than the name changes. */
  reason?: string;
  /** The product revision the form was showing. */
  expectedRevision: number;
}

export type ProductEditErrors = LoanProductErrors & { reason?: "reason_required" | "too_long" };

export type EditLoanProductResult =
  | { ok: true; changed: false }
  | { ok: true; changed: true; revision: number; fields: ProductEditField[] }
  | { ok: false; errors: ProductEditErrors; form?: "not_found" | "stale" };

/** Form field → product column it saves to. */
const COLUMN = {
  nameEn: "nameEn",
  nameBn: "nameBn",
  method: "method",
  frequency: "frequency",
  chargeLabel: "chargeLabel",
  allocation: "allocation",
  guarantors: "guarantors",
  rate: "rateBp",
  minAmount: "minAmount",
  maxAmount: "maxAmount",
  maxInstallments: "maxInstallments",
  fee: "processingFeeBp",
  lateFine: "lateFine",
  rebate: "settlementRebateBp",
} as const satisfies Record<ProductEditField, keyof typeof loanProduct.$inferSelect>;

/**
 * Saves changes to a loan product. Saving the same values again changes
 * nothing and records nothing. A switched-off product can be edited too, so it
 * can be put right before it is switched back on.
 */
export async function updateLoanProduct(
  ctx: TenantTx,
  productId: string,
  input: EditLoanProductInput,
  actor: { userId: string; device?: string },
): Promise<EditLoanProductResult> {
  const { tx, tenantId } = ctx;
  if (!UUID.test(actor.userId)) throw new Error("updateLoanProduct needs the signed-in user's id");
  if (!UUID.test(productId)) return { ok: false, errors: {}, form: "not_found" };

  // Lock the row so two saves take turns; the second then sees the new revision.
  const [current] = await tx
    .select()
    .from(loanProduct)
    .where(and(eq(loanProduct.tenantId, tenantId), eq(loanProduct.id, productId)))
    .for("update");
  if (!current) return { ok: false, errors: {}, form: "not_found" };
  if (current.revision !== input.expectedRevision) return { ok: false, errors: {}, form: "stale" };

  const checked = checkLoanProductForm({ ...input, code: current.code });
  const errors: ProductEditErrors = checked.ok ? {} : { ...checked.errors };
  delete errors.code;
  const reason = (input.reason ?? "").normalize("NFC").replace(/\s+/g, " ").trim();
  if (reason.length > MAX_PRODUCT_EDIT_REASON) errors.reason = "too_long";
  if (!checked.ok) return { ok: false, errors };

  const value = checked.value;
  const patch: Partial<typeof loanProduct.$inferInsert> = {};
  const fields: ProductEditField[] = [];
  for (const f of PRODUCT_EDIT_FIELDS) {
    const col = COLUMN[f];
    const next = value[col as keyof typeof value];
    if (next !== current[col]) {
      (patch as Record<string, unknown>)[col] = next;
      fields.push(f);
    }
  }
  if (fields.some((f) => !NAME_FIELDS.has(f)) && !reason && !errors.reason) errors.reason = "reason_required";
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  if (fields.length === 0) return { ok: true, changed: false };

  // The settings are local to this transaction; if the update fails the transaction is over anyway,
  // so they are cleared only after a successful save (a cleanup query would hide the real error).
  await setEditActor(ctx, actor, reason);
  const [saved] = await tx
    .update(loanProduct)
    .set(patch)
    .where(and(eq(loanProduct.tenantId, tenantId), eq(loanProduct.id, productId)))
    .returning({ revision: loanProduct.revision });
  await clearEditActor(ctx);

  const str = (v: unknown) => (typeof v === "bigint" ? v.toString() : v);
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  for (const f of fields) {
    before[COLUMN[f]] = str(current[COLUMN[f]]);
    after[COLUMN[f]] = str((patch as Record<string, unknown>)[COLUMN[f]]);
  }
  await recordAudit(ctx, {
    actorUserId: actor.userId,
    action: "loan.product.edit",
    entityType: "loan_product",
    entityId: productId,
    before: { fields: before },
    after: { fields: after, reason: reason || null, revision: saved!.revision },
    device: actor.device,
  });
  return { ok: true, changed: true, revision: saved!.revision, fields };
}

export interface LoanProductDetail extends LoanProductView {
  /** Applications not yet paid out (applied or approved): they keep the terms they were made with. */
  waiting: number;
  /** Running loans made under an earlier revision than the current one. */
  olderTermsLoans: number;
}

/** One product with what an edit would leave untouched. */
export async function getLoanProduct(ctx: TenantTx, productId: string): Promise<LoanProductDetail | null> {
  if (!UUID.test(productId)) return null;
  const { tx, tenantId } = ctx;
  const [row] = await tx
    .select({
      waiting: sql<number>`(select count(*)::int from loan l where l.tenant_id = ${tenantId} and l.product_id = ${productId} and l.status in ('applied', 'approved'))`,
      // Renames and switching on/off don't change terms, so only revisions that changed a money rule count.
      olderTermsLoans: sql<number>`(select count(*)::int from loan l where l.tenant_id = ${tenantId} and l.product_id = ${productId} and l.status = 'disbursed'
        and l.product_revision < coalesce((select max(e.revision) from loan_product_edit e
          where e.tenant_id = ${tenantId} and e.product_id = ${productId}
            and exists (select 1 from loan_product_edit_field f where f.tenant_id = e.tenant_id and f.edit_id = e.id
                         and f.field not in ('name_en', 'name_bn', 'active'))), 0))`,
    })
    .from(loanProduct)
    .where(and(eq(loanProduct.tenantId, tenantId), eq(loanProduct.id, productId)));
  if (!row) return null;
  const [product] = await listLoanProducts(ctx, { id: productId });
  return product ? { ...product, waiting: row.waiting, olderTermsLoans: row.olderTermsLoans } : null;
}

/** History column names → form field names (plus the on/off switch). */
const HISTORY_FIELDS = {
  name_en: "nameEn",
  name_bn: "nameBn",
  method: "method",
  frequency: "frequency",
  charge_label: "chargeLabel",
  allocation: "allocation",
  guarantors: "guarantors",
  rate_bp: "rate",
  min_amount: "minAmount",
  max_amount: "maxAmount",
  max_installments: "maxInstallments",
  processing_fee_bp: "fee",
  late_fine: "lateFine",
  settlement_rebate_bp: "rebate",
  active: "active",
} as const;
export type ProductHistoryField = (typeof HISTORY_FIELDS)[keyof typeof HISTORY_FIELDS];
const FIELD_ORDER = Object.values(HISTORY_FIELDS) as string[];

export interface LoanProductEditView {
  id: string;
  revision: number;
  reason: string | null;
  changedAt: Date;
  changedBy: { id: string; nameEn: string | null; nameBn: string | null };
  /** Values as stored: paisa, basis points, enum names, "true"/"false". */
  fields: { field: ProductHistoryField; oldValue: string | null; newValue: string | null }[];
}

/** A product's saved changes, newest first. */
export async function loanProductEditHistory({ tx, tenantId }: TenantTx, productId: string, limit = 50): Promise<LoanProductEditView[]> {
  if (!UUID.test(productId)) return [];
  const take = Math.max(1, Math.min(Math.trunc(limit) || 50, 200));
  const edits = await tx
    .select({
      id: loanProductEdit.id,
      revision: loanProductEdit.revision,
      reason: loanProductEdit.reason,
      changedAt: loanProductEdit.changedAt,
      changedById: loanProductEdit.changedBy,
      nameEn: appUser.nameEn,
      nameBn: appUser.nameBn,
    })
    .from(loanProductEdit)
    .leftJoin(appUser, and(eq(appUser.tenantId, loanProductEdit.tenantId), eq(appUser.id, loanProductEdit.changedBy)))
    .where(and(eq(loanProductEdit.tenantId, tenantId), eq(loanProductEdit.productId, productId)))
    .orderBy(desc(loanProductEdit.revision))
    .limit(take);
  if (edits.length === 0) return [];
  const rows = await tx
    .select()
    .from(loanProductEditField)
    .where(and(eq(loanProductEditField.tenantId, tenantId), inArray(loanProductEditField.editId, edits.map((e) => e.id))));
  const byEdit = new Map<string, LoanProductEditView["fields"]>();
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
