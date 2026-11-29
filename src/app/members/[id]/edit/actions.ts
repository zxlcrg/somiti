"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getAppDb, withTenant } from "@/db/client";
import { canManageMembers, updateMember, type EditFieldErrors, type EditMemberInput } from "@/modules/members";
import { getCurrentUser } from "../../../auth";

export interface EditState {
  errors?: EditFieldErrors;
  form?: "server" | "forbidden" | "not_found" | "member_inactive" | "stale";
  /** What was typed, so a failed save keeps the form filled in. */
  values?: Record<string, string>;
  /** Bumps on every failed save, so the page can move focus to the first error. */
  attempt?: number;
}

const FIELDS = [
  "nameEn",
  "nameBn",
  "guardianRelation",
  "guardianNameEn",
  "guardianNameBn",
  "phone",
  "nid",
  "dateOfBirth",
  "address",
  "commLocale",
  "removeNid",
  "reason",
  "revision",
] as const;

export async function updateMemberAction(memberId: string, prev: EditState, form: FormData): Promise<EditState> {
  const attempt = (prev.attempt ?? 0) + 1;
  const values: Record<string, string> = {};
  for (const f of FIELDS) values[f] = String(form.get(f) ?? "");

  const user = await getCurrentUser();
  if (!user) redirect("/sign-in");
  if (!canManageMembers(user.roles)) return { values, form: "forbidden", attempt };

  const revision = Number(values.revision);
  if (!Number.isInteger(revision) || revision < 0) return { values, form: "stale", attempt };

  const input: EditMemberInput = {
    nameEn: values.nameEn ?? "",
    nameBn: values.nameBn ?? "",
    guardianRelation: values.guardianRelation === "husband" || values.guardianRelation === "father" ? values.guardianRelation : "",
    guardianNameEn: values.guardianNameEn ?? "",
    guardianNameBn: values.guardianNameBn ?? "",
    phone: values.phone ?? "",
    nid: values.nid ?? "",
    dateOfBirth: values.dateOfBirth ?? "",
    address: values.address ?? "",
    commLocale: values.commLocale === "en" || values.commLocale === "bn" ? values.commLocale : "",
    removeNid: values.removeNid === "1",
    reason: values.reason,
    expectedRevision: revision,
  };

  let result;
  try {
    const device = (await headers()).get("user-agent")?.slice(0, 200) ?? undefined;
    result = await withTenant(getAppDb(), user.tenantId, (ctx) =>
      updateMember(ctx, memberId, input, { userId: user.userId, device }),
    );
  } catch (err) {
    console.error(err);
    return { values, form: "server", attempt };
  }
  if (!result.ok) return { values, errors: result.errors, form: result.form, attempt };
  redirect(`/members/${memberId}?edited=${result.changed ? "saved" : "unchanged"}`);
}
