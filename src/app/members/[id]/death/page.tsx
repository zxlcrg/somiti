import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { getLocale, getTranslations } from "next-intl/server";
import { getAppDb, withTenant } from "@/db/client";
import { tenant } from "@/db/schema";
import { defaultLocale, isLocale } from "@/i18n/config";
import { formatInteger } from "@/lib/format";
import { primaryName } from "@/lib/names";
import { memberGuarantees } from "@/modules/loans";
import { canManageMembers, deathBlockers, deathPlan, getMember, listNominees, memberDeathSettlements, type DeathPlan } from "@/modules/members";
import { requireUser } from "../../../auth";
import { MemberAvatar } from "../../member-avatar";
import { DeathForm, type PlanProps } from "./death-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("members.death");
  return { title: t("title") };
}

/** Plans go to the browser as strings: amounts are bigint paisa. */
function planProps(p: DeathPlan): PlanProps {
  return {
    shares: { count: p.shares.count, amount: String(p.shares.amount) },
    savings: p.savings.filter((a) => a.balance > 0n).map((a) => ({ id: a.accountId, code: a.productCode, no: a.accountNo, balance: String(a.balance) })),
    gross: String(p.gross),
    loans: p.loans.map((l) => ({ id: l.loanId, code: l.productCode, no: l.loanNo, owed: String(l.owed), recovered: String(l.recovered), leftOwing: String(l.leftOwing) })),
    recovered: String(p.recovered),
    net: String(p.net),
  };
}

export default async function DeathPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const t = await getTranslations("members.death");
  if (!canManageMembers(user.roles)) return <p className="notice">{t("errors.forbidden")}</p>;
  const { id } = await params;

  const data = await withTenant(getAppDb(), user.tenantId, async (ctx) => {
    const member = await getMember(ctx, id);
    if (!member) return null;
    const [day] = await ctx.tx.select({ d: tenant.businessDate }).from(tenant).where(eq(tenant.id, ctx.tenantId));
    return {
      member,
      businessDate: day!.d,
      blockers: await deathBlockers(ctx, id),
      open: (await memberDeathSettlements(ctx, id)).some((s) => s.status === "pending" || s.status === "approved"),
      nominees: await listNominees(ctx, id),
      withLoans: await deathPlan(ctx, id, true),
      withoutLoans: await deathPlan(ctx, id, false),
      guarantees: (await memberGuarantees(ctx, id)).filter((g) => g.status === "disbursed"),
    };
  });
  if (!data) notFound();
  // Already waiting or done: that's on the member's page.
  if (data.open) redirect(`/members/${id}#death-title`);

  const raw = await getLocale();
  const locale = isLocale(raw) ? raw : defaultLocale;
  const name = primaryName(data.member, locale);
  const blockers = data.blockers.filter((b) => b !== "not_active" || data.member.status !== "active");

  return (
    <div className="members">
      <Link href={`/members/${id}`} className="crumb">
        ← {name}
      </Link>
      <header className="page-head buy-head">
        <MemberAvatar member={data.member} locale={locale} />
        <div>
          <h1>{t("form.title", { name })}</h1>
          <p className="muted">{t("form.subtitle")}</p>
        </div>
      </header>

      {blockers.length > 0 ? (
        <section className="buy-card exit-blocked death-blocked" role="alert">
          <strong>{t("form.blocked")}</strong>
          <ul className="exit-blockers">
            {blockers.map((b) => (
              <li key={b}>{t(`blockers.${b}`)}</li>
            ))}
          </ul>
          <Link href={`/members/${id}`} className="btn ghost">
            ← {name}
          </Link>
        </section>
      ) : (
        <DeathForm
          memberId={id}
          businessDate={data.businessDate}
          admissionDate={data.member.admissionDate}
          nominees={data.nominees.map((n) => ({
            id: n.id,
            nameEn: n.nameEn,
            nameBn: n.nameBn,
            relation: n.relation,
            shareBp: n.shareBp,
            dateOfBirth: n.dateOfBirth,
            guardianEn: n.minorGuardianNameEn,
            guardianBn: n.minorGuardianNameBn,
          }))}
          withLoans={planProps(data.withLoans)}
          withoutLoans={planProps(data.withoutLoans)}
          guarantees={data.guarantees.map((g) => `${g.productCode} #${formatInteger(g.loanNo, locale)} (${primaryName(g.borrower, locale)})`)}
        />
      )}
    </div>
  );
}
