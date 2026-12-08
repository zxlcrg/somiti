import Link from "next/link";
import { getTranslations } from "next-intl/server";
import type { Locale } from "@/i18n/config";
import { formatDate, formatInteger, formatPercentBp, formatTaka } from "@/lib/format";
import { primaryName } from "@/lib/names";
import { splitByShares } from "@/lib/shares";
import type { DeathBlocker, DeathPlan, DeathSettlementView } from "@/modules/members";
import { DeathDecision } from "./death/death-decision";
import { nomineeHue } from "../nominee-colors";

const NOTICES = ["requested", "approved", "rejected", "cancelled"] as const;
type Notice = (typeof NOTICES)[number];

export function deathNotice(value: string | undefined): Notice | undefined {
  return NOTICES.find((n) => n === value);
}

function isoDay(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka" }).format(d);
}

const METHOD_ICON = { cash: "💵", bank: "🏦", mobile_wallet: "📱" } as const;

/**
 * The member page's death settlement panel: a quiet "Record death" link for
 * an active member, the request for a second officer to decide, and once
 * approved, who was paid what, on which voucher.
 */
export async function DeathPanel({
  memberId,
  memberName,
  memberStatus,
  settlements,
  plan,
  blockers,
  locale,
  canManage,
  userId,
  notice,
}: {
  memberId: string;
  memberName: string;
  memberStatus: "active" | "exited" | "deceased";
  settlements: DeathSettlementView[];
  /** What approving the pending request would pay today. */
  plan: DeathPlan | null;
  blockers: DeathBlocker[];
  locale: Locale;
  canManage: boolean;
  userId: string;
  notice?: Notice;
}) {
  const t = await getTranslations("members.death");
  const tShares = await getTranslations("members.shares");
  const tNominees = await getTranslations("members.nominees");
  const taka = (p: bigint) => formatTaka(p, locale);
  const num = (n: number | bigint) => formatInteger(n, locale);
  const pending = settlements.find((s) => s.status === "pending");
  const approved = settlements.find((s) => s.status === "approved");
  const shown = approved ?? pending;
  const earlier = settlements.filter((s) => s !== shown);

  // Nothing to show to staff who can't act, until it's done; an exited member can't die in the books.
  if (!approved && !canManage) return null;
  if (!shown && memberStatus !== "active") return null;

  const payeeList = (s: DeathSettlementView, amounts: bigint[] | null) => (
    <ol className="death-payees read">
      {s.payees.map((p, i) => {
        const amount = p.paid?.amount ?? amounts?.[i] ?? null;
        const guardian = p.minor ? primaryName({ nameEn: p.guardianNameEn, nameBn: p.guardianNameBn }, locale) : null;
        return (
          <li key={p.id} className="death-payee" style={{ "--h": nomineeHue(i) } as React.CSSProperties}>
            <header>
              <span className="nominee-dot" aria-hidden="true">
                {Array.from(primaryName(p, locale))[0] ?? "?"}
              </span>
              <span className="death-payee-name">
                <strong>{primaryName(p, locale)}</strong>
                <small className="muted">
                  {tNominees(`relations.${p.relation}`)} · {formatPercentBp(p.shareBp, locale)}
                  {guardian ? ` · ${t("payees.receivedBy", { name: guardian })}` : ""}
                </small>
                <small className="muted">
                  {METHOD_ICON[p.paymentMethod]} {tShares(`methods.${p.paymentMethod}`)}
                  {p.paymentRef ? ` · ${p.paymentRef}` : ""}
                  {p.paid ? ` · ${t("voucher", { no: num(p.paid.entryNo) })}` : ""}
                </small>
              </span>
              <span className="death-gets">
                <small>{p.paid ? t("payees.paidOut") : t("payees.gets")}</small>
                <strong>{amount === null ? "—" : taka(amount)}</strong>
              </span>
            </header>
          </li>
        );
      })}
    </ol>
  );

  const hadLoans = (s: DeathSettlementView) =>
    s.status === "approved" ? s.entries.some((e) => e.kind === "loan") || (s.loanLeftOwing ?? 0n) > 0n : (plan?.loans.length ?? 0) > 0;

  const facts = (s: DeathSettlementView) => (
    <dl className="exit-facts">
      <div>
        <dt>{t("facts.dateOfDeath")}</dt>
        <dd>{formatDate(s.dateOfDeath, locale)}</dd>
      </div>
      <div>
        <dt>{t("facts.proof")}</dt>
        <dd>
          {t(`proofs.${s.proofKind}`)}
          {s.proofRef ? ` · ${s.proofRef}` : ""}
        </dd>
      </div>
      {s.heirshipRef && (
        <div>
          <dt>{t("facts.heirship")}</dt>
          <dd>{s.heirshipRef}</dd>
        </div>
      )}
      {hadLoans(s) && (
        <div>
          <dt>{t("facts.loans")}</dt>
          <dd>
            {s.status === "approved"
              ? s.recoverLoans
                ? t("facts.recoverDone")
                : t("facts.recoverNoDone")
              : s.recoverLoans
                ? t("facts.recoverYes")
                : t("facts.recoverNo")}
          </dd>
        </div>
      )}
      {s.note && (
        <div>
          <dt>{t("facts.note")}</dt>
          <dd>{s.note}</dd>
        </div>
      )}
    </dl>
  );

  // The same split approval will make, on today's figures.
  const pendingAmounts = pending && plan ? splitByShares(plan.net, pending.payees.map((p) => p.shareBp)) : null;

  return (
    <section className={`exit death${approved ? " done" : pending ? " waiting" : ""}`} aria-labelledby="death-title">
      <header className="nominees-head">
        <div>
          <h2 id="death-title">
            <span aria-hidden="true">🕊️</span>{" "}
            {approved ? t("doneTitle", { name: memberName }) : pending ? t("pendingTitle") : t("title")}
          </h2>
          {!shown && <p className="muted">{t("intro")}</p>}
        </div>
        {!shown && canManage && memberStatus === "active" && (
          <Link href={`/members/${memberId}/death`} className="btn ghost small">
            {t("start")}
          </Link>
        )}
      </header>

      {notice && (
        <p className={`celebrate small${notice === "rejected" || notice === "cancelled" ? " quiet" : ""}`} role="status">
          {t(`notices.${notice}`)}
        </p>
      )}

      {approved && (
        <>
          <p className="muted">
            {t("doneBody", {
              who: approved.decidedBy ? primaryName(approved.decidedBy, locale) : "",
              date: formatDate(approved.settledOn ?? isoDay(approved.decidedAt!), locale),
            })}
          </p>
          {facts(approved)}
          <div className="share-stats exit-stats">
            <div className="share-stat a">
              <span>{t("sum.gross")}</span>
              <strong>{taka((approved.shareAmount ?? 0n) + (approved.savingsAmount ?? 0n))}</strong>
            </div>
            {(approved.loanRecovered ?? 0n) > 0n && (
              <div className="share-stat b">
                <span>{t("sum.loanTaken")}</span>
                <strong>{taka(approved.loanRecovered ?? 0n)}</strong>
              </div>
            )}
            <div className="share-stat c">
              <span>{t("sum.net")}</span>
              <strong>{taka(approved.paidOut ?? 0n)}</strong>
            </div>
          </div>
          {approved.entries.some((e) => e.loan) && (
            <ul className="settlement-lines death-loan-lines">
              {approved.entries
                .filter((e) => e.loan)
                .map((e) => (
                  <li key={String(e.entryNo)}>
                    <span aria-hidden="true">📝</span>
                    <span>
                      <Link href={`/loans/${e.loan!.id}`}>{t("sum.loan", { code: e.loan!.code, no: num(e.loan!.no) })}</Link>
                      <small className="muted">
                        {" "}
                        · {t("sum.loanSplit", { principal: taka(e.loan!.principal), charge: taka(e.loan!.interest) })} · {t("voucher", { no: num(e.entryNo) })}
                      </small>
                    </span>
                    <strong className="minus">− {taka(e.amount)}</strong>
                  </li>
                ))}
            </ul>
          )}
          {(approved.loanLeftOwing ?? 0n) > 0n && <p className="death-warn small">⚠ {t("sum.leftOwingDone", { amount: taka(approved.loanLeftOwing!) })}</p>}
          {payeeList(approved, null)}
          {approved.paidOut === 0n && <p className="muted small">{t("notPaid")}</p>}
        </>
      )}

      {!approved && pending && (
        <div className="exit-pending">
          <p>
            {t("pendingBody", {
              who: primaryName(pending.requestedBy, locale),
              date: formatDate(isoDay(pending.createdAt), locale),
              name: memberName,
            })}
          </p>
          {facts(pending)}
          {plan && (
            <ul className="settlement-lines">
              {plan.shares.amount > 0n && (
                <li>
                  <span aria-hidden="true">🪙</span>
                  <span>{t("sum.shares", { count: plan.shares.count })}</span>
                  <strong>{taka(plan.shares.amount)}</strong>
                </li>
              )}
              {plan.savings
                .filter((a) => a.balance > 0n)
                .map((a) => (
                  <li key={a.accountId}>
                    <span aria-hidden="true">🏦</span>
                    <span>{t("sum.account", { code: a.productCode, no: num(a.accountNo) })}</span>
                    <strong>{taka(a.balance)}</strong>
                  </li>
                ))}
              {plan.loans
                .filter((l) => l.recovered > 0n)
                .map((l) => (
                  <li key={l.loanId}>
                    <span aria-hidden="true">📝</span>
                    <span>{t("sum.loan", { code: l.productCode, no: num(l.loanNo) })}</span>
                    <strong className="minus">− {taka(l.recovered)}</strong>
                  </li>
                ))}
              <li className="total">
                <span aria-hidden="true">🤝</span>
                <span>{t("sum.net")}</span>
                <strong>{taka(plan.net)}</strong>
              </li>
            </ul>
          )}
          {plan?.loans
            .filter((l) => l.leftOwing > 0n)
            .map((l) => (
              <p key={l.loanId} className="death-warn small">
                ⚠ {t("sum.leftOwing", { no: num(l.loanNo), amount: taka(l.leftOwing) })}
              </p>
            ))}
          {payeeList(pending, pendingAmounts)}
          {blockers.length > 0 && (
            <ul className="exit-blockers">
              {blockers.map((b) => (
                <li key={b}>{t(`blockers.${b}`)}</li>
              ))}
            </ul>
          )}
          {canManage && (
            <DeathDecision
              memberId={memberId}
              settlementId={pending.id}
              isRequester={pending.requestedBy.id === userId}
              amountLabel={plan && plan.net > 0n ? taka(plan.net) : null}
              expectedNet={plan ? String(plan.net) : ""}
              payees={pending.payees.map((p, i) => ({
                name: primaryName(p, locale),
                amount: pendingAmounts ? taka(pendingAmounts[i]!) : "—",
                how: [
                  tShares(`methods.${p.paymentMethod}`),
                  p.paymentRef,
                  p.minor ? t("payees.receivedBy", { name: primaryName({ nameEn: p.guardianNameEn, nameBn: p.guardianNameBn }, locale) }) : null,
                ]
                  .filter(Boolean)
                  .join(" · "),
              }))}
            />
          )}
        </div>
      )}

      {canManage && earlier.length > 0 && (
        <details className="exit-history">
          <summary>{t("history")}</summary>
          <ul>
            {earlier.map((s) => (
              <li key={s.id}>
                <span className={`status-pill ${s.status === "rejected" ? "exited" : "deceased"}`}>{t(`statuses.${s.status}`)}</span>{" "}
                {formatDate(isoDay(s.createdAt), locale)} · {primaryName(s.requestedBy, locale)}
                {s.decisionNote ? ` — ${s.decisionNote}` : ""}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
