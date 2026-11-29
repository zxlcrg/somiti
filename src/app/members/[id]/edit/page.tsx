import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { defaultLocale, isLocale } from "@/i18n/config";
import { addDays } from "@/lib/dates";
import { formatDate, formatInteger } from "@/lib/format";
import { primaryName } from "@/lib/names";
import { getAppDb, withTenant } from "@/db/client";
import { canManageMembers, getMember, memberEditHistory } from "@/modules/members";
import { requireUser } from "../../../auth";
import { HistoryPanel } from "../history-panel";
import { EditMemberForm, type EditValues } from "./edit-form";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const t = await getTranslations("members.edit");
  const user = await requireUser();
  if (!canManageMembers(user.roles)) return { title: t("title") };
  const { id } = await params;
  const member = await withTenant(getAppDb(), user.tenantId, (ctx) => getMember(ctx, id)).catch(() => null);
  const raw = await getLocale();
  return { title: member ? `${t("title")}: ${primaryName(member, isLocale(raw) ? raw : defaultLocale)}` : t("title") };
}

export default async function EditMemberPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const t = await getTranslations("members");
  if (!canManageMembers(user.roles)) return <p className="notice">{t("noAccess")}</p>;
  const { id } = await params;

  const data = await withTenant(getAppDb(), user.tenantId, async (ctx) => {
    const member = await getMember(ctx, id);
    if (!member) return null;
    return { member, history: await memberEditHistory(ctx, member.id, 10) };
  });
  if (!data) notFound();
  const { member, history } = data;
  const raw = await getLocale();
  const locale = isLocale(raw) ? raw : defaultLocale;
  const name = primaryName(member, locale);

  if (member.status !== "active") {
    return (
      <div className="members">
        <Link href={`/members/${id}`} className="crumb">
          ← {name}
        </Link>
        <p className="notice">{t("edit.inactive")}</p>
      </div>
    );
  }

  const original: EditValues = {
    nameEn: member.nameEn ?? "",
    nameBn: member.nameBn ?? "",
    guardianRelation: member.guardianRelation ?? "",
    guardianNameEn: member.guardianNameEn ?? "",
    guardianNameBn: member.guardianNameBn ?? "",
    phone: member.phone.replace(/^\+88/, ""),
    address: member.address ?? "",
    nid: "",
    dateOfBirth: member.dateOfBirth ?? "",
    commLocale: member.commLocale ?? "",
  };

  return (
    <div className="members">
      <Link href={`/members/${id}`} className="crumb">
        ← {name}
      </Link>
      <header className="page-head">
        <div>
          <h1>{t("edit.heading", { name })}</h1>
          <p className="muted">
            {t("edit.subtitle", { no: formatInteger(member.memberNo, locale), date: formatDate(member.admissionDate, locale) })}
          </p>
        </div>
      </header>
      <EditMemberForm
        memberId={id}
        memberNo={member.memberNo}
        original={original}
        revision={member.revision}
        nidLast4={member.nidLast4}
        maxBirthDate={addDays(member.admissionDate, -1)}
      />
      <HistoryPanel history={history} locale={locale} memberId={id} compact />
    </div>
  );
}
