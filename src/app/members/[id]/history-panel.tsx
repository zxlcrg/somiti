import { getTranslations } from "next-intl/server";
import type { Locale } from "@/i18n/config";
import { formatDateTime, formatInteger } from "@/lib/format";
import { initial, primaryName } from "@/lib/names";
import type { MemberEditView } from "@/modules/members";
import { displayValue, IDENTITY } from "./edit/display";

/** How many edits show before "Show all". */
const FIRST = 3;

/**
 * The change history of a member's details: who changed what, when and why,
 * newest first. Values are shown as the reader would type them; the NID only
 * ever as its last four digits.
 */
export async function HistoryPanel({
  history,
  locale,
  memberId,
  compact = false,
}: {
  history: MemberEditView[];
  locale: Locale;
  memberId: string;
  compact?: boolean;
}) {
  const t = await getTranslations("members");
  const tr = (key: string) => t(key as "form.title");
  if (compact && history.length === 0) return null;

  const item = (edit: MemberEditView) => {
    const who = edit.changedBy ? primaryName(edit.changedBy, locale) : t("history.someone");
    return (
      <li key={edit.id} className="history-item">
        <span className="history-avatar" aria-hidden="true">
          {edit.changedBy ? initial(edit.changedBy, locale) : "?"}
        </span>
        <div className="history-body">
          <div className="history-meta">
            <strong>{who}</strong>
            <span className="muted">
              <time dateTime={edit.changedAt.toISOString()}>{formatDateTime(edit.changedAt, locale)}</time>
            </span>
            <span className="history-rev">{t("history.revision", { n: formatInteger(edit.revision, locale) })}</span>
          </div>
          {edit.reason && (
            <p className="history-reason">
              <span aria-hidden="true">“</span>
              {edit.reason}
              <span aria-hidden="true">”</span>
            </p>
          )}
          <ul className="history-changes">
            {edit.fields.map((f) => (
              <li key={f.field} className={IDENTITY.has(f.field) ? "identity" : undefined}>
                <span className="change-field">{t(`edit.fields.${f.field}` as "edit.fields.nameEn")}</span>
                <span className="change-values">
                  <s>{displayValue(f.field, f.oldValue, locale, tr) ?? t("edit.empty")}</s>
                  <span aria-hidden="true"> → </span>
                  <span className="sr-only">{t("history.to")}</span>
                  <b>{displayValue(f.field, f.newValue, locale, tr) ?? t("edit.empty")}</b>
                </span>
              </li>
            ))}
          </ul>
        </div>
      </li>
    );
  };

  const first = history.slice(0, FIRST);
  const rest = history.slice(FIRST);

  return (
    <section className="member-history" id={compact ? undefined : "member-history"} aria-labelledby={`history-title-${memberId}`}>
      <header className="nominees-head">
        <div>
          <h2 id={`history-title-${memberId}`}>{t("history.title")}</h2>
          <p className="muted">{t("history.subtitle")}</p>
        </div>
      </header>
      {history.length === 0 ? (
        <p className="muted history-empty">{t("history.none")}</p>
      ) : (
        <>
          <ol className="history-list">{first.map(item)}</ol>
          {rest.length > 0 && (
            <details className="history-more">
              <summary>{t("history.showAll", { count: rest.length })}</summary>
              <ol className="history-list">{rest.map(item)}</ol>
            </details>
          )}
        </>
      )}
    </section>
  );
}
