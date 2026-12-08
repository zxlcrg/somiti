"use client";

import Link from "next/link";
import { startTransition, useActionState, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { defaultLocale, isLocale } from "@/i18n/config";
import { toLatinDigits } from "@/lib/digits";
import { formatPercentBp, formatTaka } from "@/lib/format";
import { initial, primaryName } from "@/lib/names";
import { bpToPercentInput, equalShares, parseSharePercent, splitByShares } from "@/lib/shares";
import { nomineeHue } from "../../nominee-colors";
import { requestDeathAction, type DeathRequestState } from "./actions";

const RELATIONS = ["spouse", "son", "daughter", "father", "mother", "brother", "sister", "other"] as const;
const PROOFS = [
  { value: "death_certificate", icon: "📜" },
  { value: "local_certificate", icon: "🏛️" },
  { value: "hospital", icon: "🏥" },
  { value: "other", icon: "📄" },
] as const;
const METHODS = [
  { value: "cash", icon: "💵" },
  { value: "bank", icon: "🏦" },
  { value: "mobile_wallet", icon: "📱" },
] as const;
type Method = (typeof METHODS)[number]["value"];
const MAX_HEIRS = 10;
const ADULT_AGE = 18;

export interface PlanProps {
  shares: { count: number; amount: string };
  savings: { id: string; code: string; no: number; balance: string }[];
  gross: string;
  loans: { id: string; code: string; no: number; owed: string; recovered: string; leftOwing: string }[];
  recovered: string;
  net: string;
}

interface NomineeProp {
  id: string;
  nameEn: string | null;
  nameBn: string | null;
  relation: string;
  shareBp: number;
  dateOfBirth: string | null;
  guardianEn: string | null;
  guardianBn: string | null;
}

interface Pay {
  method: Method;
  ref: string;
  guardian: string;
}

interface HeirRow extends Pay {
  key: string;
  name: string;
  relation: string;
  share: string;
  phone: string;
  minor: boolean;
}

const blankHeir = (share = ""): HeirRow => ({
  key: Math.random().toString(36).slice(2),
  name: "",
  relation: "",
  share,
  phone: "",
  minor: false,
  method: "cash",
  ref: "",
  guardian: "",
});

function isMinor(dateOfBirth: string | null, on: string): boolean {
  if (!dateOfBirth) return false;
  const [by, bm, bd] = dateOfBirth.split("-").map(Number) as [number, number, number];
  const [oy, om, od] = on.split("-").map(Number) as [number, number, number];
  return oy - by - (om < bm || (om === bm && od < bd) ? 1 : 0) < ADULT_AGE;
}

export function DeathForm({
  memberId,
  businessDate,
  admissionDate,
  nominees,
  withLoans,
  withoutLoans,
  guarantees,
}: {
  memberId: string;
  businessDate: string;
  admissionDate: string;
  nominees: NomineeProp[];
  withLoans: PlanProps;
  withoutLoans: PlanProps;
  guarantees: string[];
}) {
  const t = useTranslations("members.death");
  const tShares = useTranslations("members.shares");
  const tNominees = useTranslations("members.nominees");
  const raw = useLocale();
  const locale = isLocale(raw) ? raw : defaultLocale;
  const taka = (p: string | bigint) => formatTaka(BigInt(p), locale);
  const pct = (bp: number) => formatPercentBp(bp, locale);

  const [state, action, pending] = useActionState<DeathRequestState, FormData>(requestDeathAction.bind(null, memberId), {});
  // One key per visit: a double click sends one request.
  const [submitKey] = useState(() => crypto.randomUUID());
  const [dateOfDeath, setDateOfDeath] = useState("");
  const [proofKind, setProofKind] = useState("");
  const [proofRef, setProofRef] = useState("");
  const [recoverLoans, setRecoverLoans] = useState(true);
  const [source, setSource] = useState<"nominees" | "heirs">(nominees.length ? "nominees" : "heirs");
  const [heirshipRef, setHeirshipRef] = useState("");
  const [note, setNote] = useState("");
  const [nomineePay, setNomineePay] = useState<Record<string, Pay>>(() =>
    Object.fromEntries(nominees.map((n) => [n.id, { method: "cash" as Method, ref: "", guardian: n.guardianBn ?? n.guardianEn ?? "" }])),
  );
  const [heirs, setHeirs] = useState<HeirRow[]>(() => [blankHeir("100")]);
  const [sentKeys, setSentKeys] = useState<string[]>([]);
  const [edited, setEdited] = useState<Set<string>>(new Set());
  const [seen, setSeen] = useState(state);
  if (seen !== state) {
    setSeen(state);
    setEdited(new Set());
  }
  const touch = (k: string) => setEdited((prev) => new Set(prev).add(k));

  const e = state.errors ?? {};
  const fieldErr = (f: keyof NonNullable<DeathRequestState["errors"]>) =>
    e[f] && !edited.has(f) ? t(`errors.${e[f]}` as "errors.server") : undefined;
  const payeeErr = (key: string, f: string) => {
    const i = sentKeys.indexOf(key);
    const code = i >= 0 ? (state.payees?.[i] as Record<string, string> | undefined)?.[f] : undefined;
    return code && !edited.has(`${key}.${f}`) ? t(`errors.${code}` as "errors.server") : undefined;
  };

  const plan = recoverLoans ? withLoans : withoutLoans;
  const net = BigInt(plan.net);
  const rows =
    source === "nominees"
      ? nominees.map((n) => ({ key: n.id, shareBp: n.shareBp }))
      : heirs.map((h) => ({ key: h.key, shareBp: parseSharePercent(h.share) ?? 0 }));
  const totalBp = rows.reduce((s, r) => s + r.shareBp, 0);
  const amounts = totalBp === 10_000 ? splitByShares(net, rows.map((r) => r.shareBp)) : null;
  const amountOf = (key: string) => {
    const i = rows.findIndex((r) => r.key === key);
    return amounts && i >= 0 ? amounts[i]! : null;
  };

  const payload = JSON.stringify(
    source === "nominees"
      ? nominees.map((n) => ({ nomineeId: n.id, method: nomineePay[n.id]!.method, paymentRef: nomineePay[n.id]!.ref, guardianName: nomineePay[n.id]!.guardian }))
      : heirs.map((h) => ({
          name: h.name,
          relation: h.relation,
          share: h.share,
          phone: h.phone,
          minor: h.minor,
          guardianName: h.guardian,
          method: h.method,
          paymentRef: h.ref,
        })),
  );

  const setHeir = (key: string, patch: Partial<HeirRow>) => {
    setHeirs((prev) => prev.map((h) => (h.key === key ? { ...h, ...patch } : h)));
    for (const f of Object.keys(patch)) touch(`${key}.${f === "ref" ? "paymentRef" : f === "guardian" ? "guardianName" : f}`);
  };
  const setPay = (id: string, patch: Partial<Pay>) => {
    setNomineePay((prev) => ({ ...prev, [id]: { ...prev[id]!, ...patch } }));
    for (const f of Object.keys(patch)) touch(`${id}.${f === "ref" ? "paymentRef" : f === "guardian" ? "guardianName" : f}`);
  };

  const formError =
    e.form === "shares_total"
      ? t("errors.shares_total", { pct: pct(state.totalBp ?? 0) })
      : e.form
        ? t(`errors.${e.form}` as "errors.server")
        : undefined;

  const methodPicker = (key: string, pay: Pay, onPick: (p: Partial<Pay>) => void) => (
    <div className="death-pay">
      <span className="label">{t("payees.paidBy")}</span>
      <div className="method-tiles compact" role="radiogroup" aria-label={t("payees.paidBy")}>
        {METHODS.map((m) => (
          <button key={m.value} type="button" role="radio" aria-checked={pay.method === m.value} className={pay.method === m.value ? "on" : undefined} onClick={() => onPick({ method: m.value })}>
            <span aria-hidden="true">{m.icon}</span>
            {tShares(`methods.${m.value}`)}
          </button>
        ))}
      </div>
      {payeeErr(key, "method") && <small className="field-error">{payeeErr(key, "method")}</small>}
      {pay.method !== "cash" && (
        <div className={`field ref-field${payeeErr(key, "paymentRef") ? " has-error" : ""}`}>
          <label htmlFor={`${key}-ref`}>{pay.method === "mobile_wallet" ? t("payees.refWallet") : t("payees.refBank")}</label>
          <input
            id={`${key}-ref`}
            value={pay.ref}
            inputMode={pay.method === "mobile_wallet" ? "tel" : undefined}
            maxLength={64}
            autoComplete="off"
            spellCheck={false}
            onChange={(ev) => onPick({ ref: ev.target.value })}
          />
          {payeeErr(key, "paymentRef") && <small className="field-error">{payeeErr(key, "paymentRef")}</small>}
        </div>
      )}
    </div>
  );

  const gets = (key: string) => {
    const a = amountOf(key);
    return (
      <span className="death-gets">
        <small>{t("payees.gets")}</small>
        <strong>{a === null ? "—" : taka(a)}</strong>
      </span>
    );
  };

  return (
    <form
      className="buy-shares exit-form death-form"
      noValidate
      onSubmit={(ev) => {
        ev.preventDefault();
        setSentKeys(rows.map((r) => r.key));
        const data = new FormData(ev.currentTarget);
        startTransition(() => action(data));
      }}
    >
      <input type="hidden" name="submitKey" value={submitKey} />
      <input type="hidden" name="proofKind" value={proofKind} />
      <input type="hidden" name="payeeSource" value={source} />
      <input type="hidden" name="recoverLoans" value={recoverLoans ? "1" : "0"} />
      <input type="hidden" name="payees" value={payload} />

      {/* 1. When and what proof */}
      <section className="buy-card death-step">
        <h2 className="death-step-title">
          <span className="step-no" aria-hidden="true">1</span> {t("form.step1")}
        </h2>
        <div className={`field${fieldErr("dateOfDeath") ? " has-error" : ""}`}>
          <label htmlFor="dateOfDeath">{t("form.dateOfDeath")}</label>
          <input
            id="dateOfDeath"
            name="dateOfDeath"
            type="date"
            value={dateOfDeath}
            min={admissionDate}
            max={businessDate}
            onChange={(ev) => {
              setDateOfDeath(toLatinDigits(ev.target.value));
              touch("dateOfDeath");
            }}
          />
          {fieldErr("dateOfDeath") && <small className="field-error">{fieldErr("dateOfDeath")}</small>}
        </div>
        <span className="label">{t("form.proofKind")}</span>
        <div className="method-tiles proof-tiles" role="radiogroup" aria-label={t("form.proofKind")}>
          {PROOFS.map((p) => (
            <button
              key={p.value}
              type="button"
              role="radio"
              aria-checked={proofKind === p.value}
              className={proofKind === p.value ? "on" : undefined}
              onClick={() => {
                setProofKind(p.value);
                touch("proofKind");
              }}
            >
              <span aria-hidden="true">{p.icon}</span>
              {t(`proofs.${p.value}`)}
            </button>
          ))}
        </div>
        {fieldErr("proofKind") && <small className="field-error">{fieldErr("proofKind")}</small>}
        <div className={`field${fieldErr("proofRef") ? " has-error" : ""}`}>
          <label htmlFor="proofRef">{t("form.proofRef")}</label>
          <input
            id="proofRef"
            name="proofRef"
            value={proofRef}
            maxLength={64}
            autoComplete="off"
            spellCheck={false}
            onChange={(ev) => {
              setProofRef(ev.target.value);
              touch("proofRef");
            }}
          />
          {fieldErr("proofRef") && <small className="field-error">{fieldErr("proofRef")}</small>}
        </div>
      </section>

      {/* 2. What the estate comes to */}
      <section className="buy-card death-step settlement">
        <h2 className="death-step-title">
          <span className="step-no" aria-hidden="true">2</span> {t("form.step2")}
        </h2>
        {BigInt(plan.gross) === 0n ? (
          <p className="muted">{t("sum.nothing")}</p>
        ) : (
          <ul className="settlement-lines">
            {BigInt(plan.shares.amount) > 0n && (
              <li>
                <span aria-hidden="true">🪙</span>
                <span>{t("sum.shares", { count: plan.shares.count })}</span>
                <strong>{taka(plan.shares.amount)}</strong>
              </li>
            )}
            {plan.savings.map((a) => (
              <li key={a.id}>
                <span aria-hidden="true">🏦</span>
                <span>{t("sum.account", { code: a.code, no: a.no })}</span>
                <strong>{taka(a.balance)}</strong>
              </li>
            ))}
          </ul>
        )}
        {withLoans.loans.length > 0 && (
          <>
            <div className="amount-due death-sub">
              <span>{t("sum.gross")}</span>
              <strong>{taka(plan.gross)}</strong>
            </div>
            <label className="death-toggle">
              <input type="checkbox" checked={recoverLoans} onChange={(ev) => setRecoverLoans(ev.target.checked)} />
              <span>
                <strong>{t("form.recoverLoans")}</strong>
                <small className="muted">{t("form.recoverHint")}</small>
              </span>
            </label>
            <ul className="settlement-lines death-loans">
              {plan.loans.map((l) => (
                <li key={l.id}>
                  <span aria-hidden="true">📝</span>
                  <span>
                    {t("sum.loan", { code: l.code, no: l.no })} <small className="muted">· {taka(l.owed)}</small>
                  </span>
                  <strong className={BigInt(l.recovered) > 0n ? "minus" : undefined}>
                    {BigInt(l.recovered) > 0n ? `− ${taka(l.recovered)}` : "—"}
                  </strong>
                </li>
              ))}
            </ul>
            {plan.loans
              .filter((l) => BigInt(l.leftOwing) > 0n)
              .map((l) => (
                <p key={l.id} className="death-warn small">
                  ⚠ {t("sum.leftOwing", { no: l.no, amount: taka(l.leftOwing) })}
                </p>
              ))}
          </>
        )}
        <div className="amount-due exit-due">
          <span>{t("sum.net")}</span>
          <strong>{taka(plan.net)}</strong>
        </div>
        <p className="muted small">{t("form.estimate")}</p>
        {guarantees.length > 0 && <p className="death-warn small">⚠ {t("form.guarantees", { loans: guarantees.join(", ") })}</p>}
      </section>

      {/* 3. Who gets the money */}
      <section className="buy-card death-step">
        <h2 className="death-step-title">
          <span className="step-no" aria-hidden="true">3</span> {t("form.step3")}
        </h2>
        {source === "nominees" ? (
          <>
            <p className="muted small">{t("payees.nominees")}</p>
            <ol className="death-payees">
              {nominees.map((n, i) => {
                const pay = nomineePay[n.id]!;
                const minor = isMinor(n.dateOfBirth, businessDate);
                const name = primaryName(n, locale);
                return (
                  <li key={n.id} className="death-payee" style={{ "--h": nomineeHue(i) } as React.CSSProperties}>
                    <header>
                      <span className="nominee-dot" aria-hidden="true">
                        {initial(n, locale)}
                      </span>
                      <span className="death-payee-name">
                        <strong>{name}</strong>
                        <small className="muted">
                          {tNominees(`relations.${n.relation}` as "relations.spouse")} · {pct(n.shareBp)}
                        </small>
                      </span>
                      {gets(n.id)}
                    </header>
                    {minor && (
                      <div className={`field minor-box${payeeErr(n.id, "guardianName") ? " has-error" : ""}`}>
                        <label htmlFor={`${n.id}-guardian`}>{t("payees.guardian")}</label>
                        <input id={`${n.id}-guardian`} value={pay.guardian} maxLength={120} onChange={(ev) => setPay(n.id, { guardian: ev.target.value })} />
                        {payeeErr(n.id, "guardianName") ? (
                          <small className="field-error">{payeeErr(n.id, "guardianName")}</small>
                        ) : (
                          <small>{t("payees.minorNote")}</small>
                        )}
                      </div>
                    )}
                    {methodPicker(n.id, pay, (p) => setPay(n.id, p))}
                  </li>
                );
              })}
            </ol>
            <button type="button" className="link death-switch" onClick={() => setSource("heirs")}>
              {t("payees.useHeirs")} →
            </button>
          </>
        ) : (
          <>
            <p className="muted small">{nominees.length ? t("payees.useHeirs") : t("payees.noNominees")}</p>
            <div className={`field${fieldErr("heirshipRef") ? " has-error" : ""}`}>
              <label htmlFor="heirshipRef">{t("payees.heirshipRef")}</label>
              <input
                id="heirshipRef"
                name="heirshipRef"
                value={heirshipRef}
                maxLength={64}
                autoComplete="off"
                onChange={(ev) => {
                  setHeirshipRef(ev.target.value);
                  touch("heirshipRef");
                }}
              />
              {fieldErr("heirshipRef") && <small className="field-error">{fieldErr("heirshipRef")}</small>}
            </div>

            <div className={`share-meter ${totalBp === 10_000 ? "complete" : totalBp > 10_000 ? "over" : "left"}`} aria-live="polite">
              <div className="share-meter-row">
                <strong>{t("payees.total", { pct: pct(totalBp) })}</strong>
                <span className="share-status">
                  {totalBp === 10_000
                    ? `✓ ${t("payees.complete")}`
                    : totalBp > 10_000
                      ? t("payees.over", { pct: pct(totalBp - 10_000) })
                      : t("payees.left", { pct: pct(10_000 - totalBp) })}
                </span>
                {heirs.length > 1 && (
                  <button
                    type="button"
                    className="btn ghost small"
                    onClick={() => {
                      const split = equalShares(heirs.length);
                      setHeirs((prev) => prev.map((h, i) => ({ ...h, share: bpToPercentInput(split[i]!) })));
                      setEdited((prev) => new Set([...prev, ...heirs.map((h) => `${h.key}.share`)]));
                    }}
                  >
                    ⚖ {t("payees.splitEqually")}
                  </button>
                )}
              </div>
            </div>

            <ol className="death-payees">
              {heirs.map((h, i) => {
                const id = (f: string) => `${h.key}-${f}`;
                const err = (f: string) => payeeErr(h.key, f);
                return (
                  <li key={h.key} className="death-payee" style={{ "--h": nomineeHue(i) } as React.CSSProperties}>
                    <header>
                      <span className="nominee-dot" aria-hidden="true">
                        {h.name.trim() ? initial({ nameEn: h.name, nameBn: null }, locale) : i + 1}
                      </span>
                      <span className="death-payee-name">
                        <strong>{h.name.trim() || t("payees.heir", { n: i + 1 })}</strong>
                      </span>
                      {gets(h.key)}
                    </header>
                    <div className="grid-2">
                      <div className={`field${err("name") ? " has-error" : ""}`}>
                        <label htmlFor={id("name")}>{t("payees.name")}</label>
                        <input id={id("name")} value={h.name} maxLength={120} onChange={(ev) => setHeir(h.key, { name: ev.target.value })} />
                        {err("name") && <small className="field-error">{err("name")}</small>}
                      </div>
                      <div className={`field${err("relation") ? " has-error" : ""}`}>
                        <label htmlFor={id("relation")}>{t("payees.relation")}</label>
                        <select id={id("relation")} value={h.relation} onChange={(ev) => setHeir(h.key, { relation: ev.target.value })}>
                          <option value="">{t("payees.choose")}</option>
                          {RELATIONS.map((r) => (
                            <option key={r} value={r}>
                              {tNominees(`relations.${r}`)}
                            </option>
                          ))}
                        </select>
                        {err("relation") && <small className="field-error">{err("relation")}</small>}
                      </div>
                      <div className={`field${err("share") ? " has-error" : ""}`}>
                        <label htmlFor={id("share")}>{t("payees.share")}</label>
                        <div className="pct-input">
                          <input id={id("share")} value={h.share} inputMode="decimal" placeholder="0" onChange={(ev) => setHeir(h.key, { share: ev.target.value })} />
                          <span>%</span>
                        </div>
                        {err("share") && <small className="field-error">{err("share")}</small>}
                      </div>
                      <div className={`field${err("phone") ? " has-error" : ""}`}>
                        <label htmlFor={id("phone")}>{t("payees.phone")}</label>
                        <input id={id("phone")} type="tel" inputMode="tel" placeholder="017XX-XXXXXX" value={h.phone} onChange={(ev) => setHeir(h.key, { phone: ev.target.value })} />
                        {err("phone") && <small className="field-error">{err("phone")}</small>}
                      </div>
                    </div>
                    <label className="death-minor">
                      <input type="checkbox" checked={h.minor} onChange={(ev) => setHeir(h.key, { minor: ev.target.checked })} /> {t("payees.minor")}
                    </label>
                    {h.minor && (
                      <div className={`field minor-box${err("guardianName") ? " has-error" : ""}`}>
                        <label htmlFor={id("guardian")}>{t("payees.guardian")}</label>
                        <input id={id("guardian")} value={h.guardian} maxLength={120} onChange={(ev) => setHeir(h.key, { guardian: ev.target.value })} />
                        {err("guardianName") ? <small className="field-error">{err("guardianName")}</small> : <small>{t("payees.minorNote")}</small>}
                      </div>
                    )}
                    {methodPicker(h.key, h, (p) => setHeir(h.key, p))}
                    {heirs.length > 1 && (
                      <button type="button" className="link danger death-remove" onClick={() => setHeirs((prev) => prev.filter((x) => x.key !== h.key))}>
                        {t("payees.remove")}
                      </button>
                    )}
                  </li>
                );
              })}
            </ol>
            {heirs.length < MAX_HEIRS && (
              <button
                type="button"
                className="btn ghost small"
                onClick={() => setHeirs((prev) => [...prev, blankHeir(totalBp < 10_000 ? bpToPercentInput(10_000 - totalBp) : "")])}
              >
                + {t("payees.addHeir")}
              </button>
            )}
            {nominees.length > 0 && (
              <button type="button" className="link death-switch" onClick={() => setSource("nominees")}>
                ← {t("payees.useNominees")}
              </button>
            )}
          </>
        )}
      </section>

      {/* 4. Note */}
      <section className="buy-card death-step">
        <h2 className="death-step-title">
          <span className="step-no" aria-hidden="true">4</span> {t("form.step4")}
        </h2>
        <div className={`field${fieldErr("note") ? " has-error" : ""}`}>
          <label htmlFor="note">{t("form.note")}</label>
          <textarea
            id="note"
            name="note"
            rows={2}
            value={note}
            maxLength={1000}
            placeholder={t("form.notePlaceholder")}
            onChange={(ev) => {
              setNote(ev.target.value);
              touch("note");
            }}
          />
          {fieldErr("note") && <small className="field-error">{fieldErr("note")}</small>}
        </div>
      </section>

      {formError && (
        <p className="form-error" role="alert" key={state.attempt}>
          {formError}
        </p>
      )}

      <div className="form-actions">
        <Link href={`/members/${memberId}`} className="btn ghost">
          {t("form.back")}
        </Link>
        <button className="btn primary" disabled={pending}>
          {pending ? (
            <>
              <span className="spinner" aria-hidden="true" /> {t("form.sending")}
            </>
          ) : (
            t("form.submit")
          )}
        </button>
      </div>
    </form>
  );
}
