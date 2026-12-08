"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getAppDb, withTenant } from "@/db/client";
import { LedgerError, type LedgerErrorCode } from "@/modules/ledger";
import {
  approveDeathSettlement,
  cancelDeathSettlement,
  canManageMembers,
  rejectDeathSettlement,
  requestDeathSettlement,
  type DeathDecisionError,
  type DeathFieldError,
  type DeathFormError,
  type DeathPayeeError,
  type DeathPayeeInput,
} from "@/modules/members";
import { getCurrentUser } from "../../../auth";

/** Ledger refusals an officer can understand and act on. */
const LEDGER_MESSAGES = new Set<LedgerErrorCode>(["DAY_CLOSED", "NO_OPEN_PERIOD"]);

type FormError = "forbidden" | "server" | LedgerErrorCode;
type Fields = "dateOfDeath" | "proofKind" | "proofRef" | "payeeSource" | "heirshipRef" | "note";

async function officer() {
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in");
  const device = (await headers()).get("user-agent")?.slice(0, 200) ?? undefined;
  return { user, device, allowed: canManageMembers(user.roles) };
}

export interface DeathRequestState {
  errors?: Partial<Record<Fields, DeathFieldError>> & { form?: DeathFormError | FormError };
  payees?: Record<number, Partial<Record<keyof DeathPayeeInput, DeathPayeeError>>>;
  totalBp?: number;
  attempt?: number;
}

function parsePayees(raw: FormDataEntryValue | null): DeathPayeeInput[] {
  try {
    const value: unknown = JSON.parse(String(raw ?? "[]"));
    if (!Array.isArray(value)) return [];
    const str = (v: unknown) => (typeof v === "string" ? v : undefined);
    return value.slice(0, 20).map((p: Record<string, unknown>) => ({
      nomineeId: str(p.nomineeId),
      name: str(p.name),
      relation: str(p.relation),
      phone: str(p.phone),
      share: str(p.share),
      minor: p.minor === true,
      guardianName: str(p.guardianName),
      method: str(p.method),
      paymentRef: str(p.paymentRef),
    }));
  } catch {
    return [];
  }
}

export async function requestDeathAction(memberId: string, prev: DeathRequestState, form: FormData): Promise<DeathRequestState> {
  const attempt = (prev.attempt ?? 0) + 1;
  const { user, device, allowed } = await officer();
  if (!allowed) return { errors: { form: "forbidden" }, attempt };
  let result;
  try {
    result = await withTenant(getAppDb(), user.tenantId, (ctx) =>
      requestDeathSettlement(
        ctx,
        {
          memberId,
          dateOfDeath: String(form.get("dateOfDeath") ?? ""),
          proofKind: String(form.get("proofKind") ?? ""),
          proofRef: String(form.get("proofRef") ?? ""),
          payeeSource: String(form.get("payeeSource") ?? ""),
          heirshipRef: String(form.get("heirshipRef") ?? ""),
          recoverLoans: form.get("recoverLoans") === "1",
          note: String(form.get("note") ?? ""),
          payees: parsePayees(form.get("payees")),
          submitKey: String(form.get("submitKey") ?? ""),
        },
        { userId: user.userId, device },
      ),
    );
  } catch (err) {
    console.error(err);
    return { errors: { form: "server" }, attempt };
  }
  if (!result.ok) return { errors: result.errors, payees: result.payees, totalBp: result.totalBp, attempt };
  revalidatePath(`/members/${memberId}`);
  redirect(`/members/${memberId}?death=requested#death-title`);
}

export interface DeathDecisionState {
  error?: DeathDecisionError | FormError;
  attempt?: number;
}

async function decide(
  memberId: string,
  prev: DeathDecisionState,
  outcome: "approved" | "rejected" | "cancelled",
  run: (ctx: Parameters<Parameters<typeof withTenant>[2]>[0], userId: string, device?: string) => Promise<{ ok: true } | { ok: false; error: DeathDecisionError }>,
): Promise<DeathDecisionState> {
  const attempt = (prev.attempt ?? 0) + 1;
  const { user, device, allowed } = await officer();
  if (!allowed) return { error: "forbidden", attempt };
  let result;
  try {
    result = await withTenant(getAppDb(), user.tenantId, (ctx) => run(ctx, user.userId, device));
  } catch (err) {
    if (err instanceof LedgerError && LEDGER_MESSAGES.has(err.code)) return { error: err.code, attempt };
    console.error(err);
    return { error: "server", attempt };
  }
  if (!result.ok) return { error: result.error, attempt };
  revalidatePath(`/members/${memberId}`);
  revalidatePath("/members");
  revalidatePath("/dashboard");
  redirect(`/members/${memberId}?death=${outcome}#death-title`);
}

export async function approveDeathAction(
  memberId: string,
  settlementId: string,
  expectedNet: string,
  prev: DeathDecisionState,
): Promise<DeathDecisionState> {
  // The checker must approve the amounts they saw; without them, ask them to look again.
  if (!/^-?\d{1,15}$/.test(expectedNet)) return { error: "amount_changed", attempt: (prev.attempt ?? 0) + 1 };
  const net = BigInt(expectedNet);
  return decide(memberId, prev, "approved", (ctx, userId, device) =>
    approveDeathSettlement(ctx, { settlementId, userId, device, expectedNet: net }),
  );
}

export async function rejectDeathAction(memberId: string, settlementId: string, prev: DeathDecisionState, form: FormData): Promise<DeathDecisionState> {
  const note = String(form.get("note") ?? "");
  return decide(memberId, prev, "rejected", (ctx, userId, device) => rejectDeathSettlement(ctx, { settlementId, userId, device, note }));
}

export async function cancelDeathAction(memberId: string, settlementId: string, prev: DeathDecisionState): Promise<DeathDecisionState> {
  return decide(memberId, prev, "cancelled", (ctx, userId, device) => cancelDeathSettlement(ctx, { settlementId, userId, device }));
}
