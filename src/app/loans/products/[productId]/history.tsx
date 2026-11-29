import { getTranslations } from "next-intl/server";
import type { Locale } from "@/i18n/config";
import { formatDateTime, formatInteger } from "@/lib/format";
import { initial, primaryName } from "@/lib/names";
import type { ChargeLabel, LoanProductEditView } from "@/modules/loans";
import { NAME_ONLY, showStored } from "../display";

/** How many edits show before "Show older changes". */
const FIRST = 3;

/**
 * A loan product's change history: who changed which term, when and why,
 * newest first, in the reader's language and digits.
 */
export async function ProductHistory({ history, locale, chargeLabel }: { history: LoanProductEditView[]; locale: Locale; chargeLabel: ChargeLabel }) {
  const t = await getTranslations("loans");
  const tr = (key: string, values?: Record<string, string | number>) => t(key as "title", values as never);

  // The charge word as it stood after each edit, for its allocation line: walk back from today's word.
  const labelAfter = new Map<string, string>();
  let label: string = chargeLabel;
  for (const edit of history) {
    labelAfter.set(edit.id, label);
    const changed = edit.fields.find((f) => f.field === "chargeLabel");
    if (changed?.oldValue) label = changed.oldValue;
  }

  const item = (edit: LoanProductEditView) => {
    const word = t(`chargeLabel.${(labelAfter.get(edit.id) ?? chargeLabel) as ChargeLabel}`);
    return (
      <li key={edit.id} className="history-item">
        <span className="history-avatar" aria-hidden="true">
          {initial(edit.changedBy, locale)}
        </span>
        <div className="history-body">
          <div className="history-meta">
            <strong>{primaryName(edit.changedBy, locale) || t("productHistory.someone")}</strong>
            <span className="muted">
              <time dateTime={edit.changedAt.toISOString()}>{formatDateTime(edit.changedAt, locale)}</time>
            </span>
            <span className="history-rev">{t("productHistory.revision", { n: formatInteger(edit.revision, locale) })}</span>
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
              <li key={f.field} className={NAME_ONLY.has(f.field) || f.field === "active" ? undefined : "identity"}>
                <span className="change-field">{t(`productEdit.fields.${f.field}` as "productEdit.fields.rate")}</span>
                <span className="change-values">
                  <s>{showStored(f.field, f.oldValue, locale, tr, word)}</s>
                  <span aria-hidden="true"> → </span>
                  <span className="sr-only">{t("productEdit.to")}</span>
                  <b>{showStored(f.field, f.newValue, locale, tr, word)}</b>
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
    <section className="member-history product-history" aria-labelledby="product-history-title">
      <header className="nominees-head">
        <div>
          <h2 id="product-history-title">{t("productHistory.title")}</h2>
          <p className="muted">{t("productHistory.subtitle")}</p>
        </div>
      </header>
      {history.length === 0 ? (
        <p className="muted history-empty">{t("productHistory.none")}</p>
      ) : (
        <>
          <ol className="history-list">{first.map(item)}</ol>
          {rest.length > 0 && (
            <details className="history-more">
              <summary>{t("productHistory.showAll", { count: rest.length })}</summary>
              <ol className="history-list">{rest.map(item)}</ol>
            </details>
          )}
        </>
      )}
    </section>
  );
}
