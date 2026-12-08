"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { defaultLocale, isLocale } from "@/i18n/config";
import { toLatinDigits } from "@/lib/digits";
import { formatInteger, formatTaka } from "@/lib/format";
import { parseTaka } from "@/lib/money";
import { parsePercent } from "@/modules/loans/percent";
import { buildSchedule, summarize, type LoanFrequency, type LoanMethod } from "@/modules/loans/schedule";
import { createLoanProductAction, updateLoanProductAction, type EditProductState, type LoanProductState } from "../../actions";
import { canonical, NAME_ONLY, PRODUCT_FIELDS, showStored, type ProductField, type ProductValues } from "../display";

const METHODS: { key: LoanMethod; icon: string }[] = [
  { key: "flat", icon: "📏" },
  { key: "declining", icon: "📉" },
];
const FREQUENCIES: { key: LoanFrequency; icon: string }[] = [
  { key: "weekly", icon: "🗓️" },
  { key: "monthly", icon: "🌙" },
];
const MAX_REASON = 500;

/** Radio-group keys: arrows move the choice (and focus) to the next or previous option. */
function radioKeys(ev: React.KeyboardEvent<HTMLElement>) {
  const keys = ["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"];
  if (!keys.includes(ev.key)) return;
  const items = Array.from(ev.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
  const at = items.findIndex((b) => b === document.activeElement);
  if (at < 0) return;
  ev.preventDefault();
  const step = ev.key === "ArrowRight" || ev.key === "ArrowDown" ? 1 : -1;
  const next = items[(at + step + items.length) % items.length]!;
  next.focus();
  next.click();
}
const FORM_ID = "loan-product-form";

type Field = ProductField | "code";

const BLANK: Record<Field, string> = {
  code: "",
  nameEn: "",
  nameBn: "",
  rate: "",
  minAmount: "",
  maxAmount: "",
  maxInstallments: "",
  fee: "",
  lateFine: "",
  rebate: "",
  guarantors: "1",
  method: "flat",
  frequency: "monthly",
  chargeLabel: "service_charge",
  allocation: "interest_first",
};

/** Editing an existing product: what it is now, and what an edit leaves alone. */
export interface ProductEditProps {
  productId: string;
  code: string;
  revision: number;
  original: ProductValues;
  /** Paid-out loans still running, and applications not yet paid out. */
  liveLoans: number;
  waiting: number;
}

type State = LoanProductState & EditProductState;

export function LoanProductForm({ edit }: { edit?: ProductEditProps } = {}) {
  const t = useTranslations("loans");
  const raw = useLocale();
  const locale = isLocale(raw) ? raw : defaultLocale;
  const router = useRouter();
  const [state, action, pending] = useActionState<State, FormData>(
    (edit ? updateLoanProductAction.bind(null, edit.productId) : createLoanProductAction) as (s: State, f: FormData) => Promise<State>,
    {},
  );
  const [v, setV] = useState<Record<Field, string>>(() =>
    edit ? { ...BLANK, ...edit.original, code: edit.code, ...(state.values as Partial<ProductValues>) } : BLANK,
  );
  const [reason, setReason] = useState(state.values?.reason ?? "");
  const [edited, setEdited] = useState<Set<string>>(new Set());
  const [seen, setSeen] = useState(state);
  if (seen !== state) {
    setSeen(state);
    setEdited(new Set());
  }
  const [leaveTo, setLeaveTo] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const leaveRef = useRef<HTMLDialogElement>(null);
  const leaveFrom = useRef<HTMLElement | null>(null);
  const submitting = useRef(false);

  const set = (f: Field, value: string) => {
    setV((prev) => ({ ...prev, [f]: value }));
    setEdited((prev) => new Set(prev).add(f));
  };
  const e = (state.errors ?? {}) as Record<string, string | undefined>;
  const err = (f: string) => (e[f] && !edited.has(f) ? t(`productErrors.${e[f]}` as "productErrors.required") : undefined);
  const taka = (p: bigint) => formatTaka(p, locale);

  // A worked example: the largest loan over the longest term, so the officer sees what a member would pay.
  const rateBp = parsePercent(v.rate, 10_000);
  const feeBp = v.fee.trim() ? parsePercent(v.fee, 1000) : 0;
  const max = parseTaka(v.maxAmount);
  const min = parseTaka(v.minAmount);
  const lateFine = v.lateFine.trim() ? parseTaka(v.lateFine) : null;
  const nText = toLatinDigits(v.maxInstallments.trim());
  const n = /^\d{1,3}$/.test(nText) ? Number(nText) : 0;
  const example =
    rateBp !== null && max && max > 0n && !(min !== null && min > max) && n >= 1 && n <= 520 && max / BigInt(n) >= 100n
      ? summarize(buildSchedule({ principal: max, method: v.method as LoanMethod, rateBp, frequency: v.frequency as LoanFrequency, installments: n }, "2026-01-01"))
      : null;
  const charge = t(`chargeLabel.${v.chargeLabel as "interest"}`);

  // ---- Editing: what changed, and what it was ----
  const tr = (key: string, values?: Record<string, string | number>) => t(key as "title", values as never);
  const isChanged = (f: ProductField) => !!edit && canonical(f, v[f]) !== canonical(f, edit.original[f]);
  const changes = edit ? PRODUCT_FIELDS.filter(isChanged) : [];
  const needsReason = changes.some((f) => !NAME_ONLY.has(f));
  const dirty = changes.length > 0 || reason.trim() !== "";
  const originalCharge = edit ? t(`chargeLabel.${edit.original.chargeLabel as "interest"}`) : charge;
  const shown = (f: ProductField, values: ProductValues, word: string) => showStored(f, canonical(f, values[f]), locale, tr, word);
  const was = (f: ProductField) => (edit ? shown(f, edit.original, originalCharge) : "");
  const undo = (f: ProductField) => () => edit && set(f, edit.original[f]);
  const reasonError = e.reason && !edited.has("reason") ? t(`productEdit.errors.${e.reason}` as "productEdit.errors.reason_required") : undefined;
  const errorCount = Object.keys(e).filter((k) => !edited.has(k)).length;

  const wasLine = (f: ProductField) =>
    isChanged(f) ? (
      <small className="was">
        <span>
          {t("productEdit.was")}: <b>{was(f)}</b>
        </span>
        <button type="button" className="undo" onClick={undo(f)}>
          ↺ {t("productEdit.undo")}
        </button>
      </small>
    ) : null;
  const dot = (f: ProductField) => (isChanged(f) ? <span className="changed-dot" aria-hidden="true" /> : null);

  // After a failed save, take the reader to the first problem (or the message at the top).
  useEffect(() => {
    if (!state.attempt) return;
    submitting.current = false;
    const first =
      formRef.current?.querySelector<HTMLElement>(".has-error input:not([type=hidden]), .has-error textarea") ??
      document.querySelector<HTMLElement>(".lpf-form-error");
    if (!first) return;
    const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    first.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "center" });
    first.focus({ preventScroll: true });
  }, [state.attempt]);

  // Unsaved changes: warn on closing the tab or reloading, and ask before following any link on the page.
  useEffect(() => {
    if (!edit || !dirty) return;
    const onUnload = (ev: BeforeUnloadEvent) => {
      if (submitting.current) return;
      ev.preventDefault();
    };
    const onClick = (ev: MouseEvent) => {
      if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
      const a = (ev.target as Element | null)?.closest?.("a[href]");
      if (!(a instanceof HTMLAnchorElement) || a.target === "_blank" || a.dataset.leave === "ok") return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      ev.preventDefault();
      ev.stopPropagation();
      leaveFrom.current = a;
      setLeaveTo(url.pathname + url.search + url.hash);
    };
    window.addEventListener("beforeunload", onUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [edit, dirty]);

  useEffect(() => {
    const dialog = leaveRef.current;
    if (!dialog) return;
    if (leaveTo && !dialog.open) dialog.showModal();
    if (!leaveTo && dialog.open) dialog.close();
  }, [leaveTo]);
  const stay = () => {
    setLeaveTo(null);
    leaveFrom.current?.focus();
  };

  const text = (f: ProductField | "code", opts: { placeholder?: string; money?: boolean; suffix?: string; lang?: string; hint?: string; max?: number }) => {
    const changed = f !== "code" && isChanged(f);
    return (
      <div className={`field${err(f) ? " has-error" : ""}${changed ? " is-changed" : ""}`}>
        <label htmlFor={f}>
          {t(`productForm.${f}` as "productForm.code")}
          {f !== "code" && dot(f)}
        </label>
        {opts.money || opts.suffix ? (
          <span className={opts.money ? "money-input" : "suffix-input"}>
            {opts.money && <span aria-hidden="true">৳</span>}
            <input
              id={f}
              name={f}
              inputMode="decimal"
              autoComplete="off"
              value={v[f]}
              onChange={(ev) => set(f, ev.target.value)}
              aria-invalid={err(f) ? true : undefined}
              aria-describedby={err(f) ? `${f}-error` : opts.hint ? `${f}-hint` : undefined}
              placeholder={opts.placeholder}
            />
            {opts.suffix && <span aria-hidden="true">{opts.suffix}</span>}
          </span>
        ) : (
          <input
            id={f}
            name={f}
            lang={opts.lang}
            maxLength={opts.max}
            autoComplete="off"
            value={v[f]}
            className={f === "code" ? "code-input" : undefined}
            onChange={(ev) => set(f, f === "code" ? ev.target.value.toUpperCase() : ev.target.value)}
            aria-invalid={err(f) ? true : undefined}
            aria-describedby={err(f) ? `${f}-error` : opts.hint ? `${f}-hint` : undefined}
            placeholder={opts.placeholder}
          />
        )}
        {err(f) ? (
          <small className="field-error" id={`${f}-error`}>
            {err(f)}
          </small>
        ) : changed ? null : opts.hint ? (
          <small id={`${f}-hint`}>{opts.hint}</small>
        ) : null}
        {f !== "code" && wasLine(f)}
      </div>
    );
  };

  const tiles = <K extends string>(f: ProductField, items: { key: K; icon: string }[], label: string, prefix: string) => (
    <div className={`choice-group${isChanged(f) ? " is-changed" : ""}`}>
      <span className="label">
        {label}
        {dot(f)}
      </span>
      <div className="choice-tiles" role="radiogroup" aria-label={label} onKeyDown={radioKeys}>
        {items.map((it) => (
          <button key={it.key} type="button" role="radio" aria-checked={v[f] === it.key} tabIndex={v[f] === it.key ? 0 : -1} className={`choice c-${it.key}${v[f] === it.key ? " on" : ""}`} onClick={() => set(f, it.key)}>
            <span className="choice-icon" aria-hidden="true">
              {it.icon}
            </span>
            <strong>{t(`${prefix}.${it.key}` as "method.flat")}</strong>
            <small>{t(`${prefix}Hint.${it.key}` as "methodHint.flat")}</small>
          </button>
        ))}
      </div>
      {wasLine(f)}
    </div>
  );

  // What an edit leaves alone; shown first on phones, beside the form on wide screens.
  const keepCard = (where: string) =>
    edit && (
      <div className={`loan-card keep-card ${where}`} role="note">
        <span className="keep-icon" aria-hidden="true">
          🛡
        </span>
        <div>
          <strong>{t("productEdit.keepTitle")}</strong>
          <p>
            {edit.liveLoans + edit.waiting > 0
              ? t("productEdit.keepBody", {
                  loans: t("productEdit.keepLoans", { n: formatInteger(edit.liveLoans, locale), count: edit.liveLoans }),
                  applications: t("productEdit.keepApplications", { n: formatInteger(edit.waiting, locale), count: edit.waiting }),
                })
              : t("productEdit.keepNone")}
          </p>
        </div>
      </div>
    );

  const formError = state.form
    ? state.form === "stale"
      ? t("productEdit.stale")
      : state.form === "not_found"
        ? t("productEdit.notFound")
        : t(`productErrors.${state.form}` as "productErrors.server")
    : e.form
      ? t(`productErrors.${e.form}` as "productErrors.server")
      : edit && errorCount > 0
        ? t("productEdit.fixErrors", { count: errorCount })
        : undefined;

  return (
    <>
      <form
        ref={formRef}
        id={FORM_ID}
        action={action}
        className={`loan-product-form${edit ? " is-edit" : ""}`}
        noValidate
        onSubmit={() => {
          submitting.current = true;
        }}
      >
        <input type="hidden" name="method" value={v.method} />
        <input type="hidden" name="frequency" value={v.frequency} />
        <input type="hidden" name="chargeLabel" value={v.chargeLabel} />
        <input type="hidden" name="allocation" value={v.allocation} />
        <input type="hidden" name="guarantors" value={v.guarantors} />
        {edit && <input type="hidden" name="revision" value={edit.revision} />}
        <div className="lpf-main">
          {edit && formError && (
            <p className="form-error lpf-form-error" role="alert" tabIndex={-1} key={state.attempt}>
              <span>{formError}</span>
              {state.form === "stale" && (
                <a href={`/loans/products/${edit.productId}/edit`} className="btn ghost small" data-leave="ok">
                  ⟳ {t("productEdit.reload")}
                </a>
              )}
            </p>
          )}
          {keepCard("keep-top")}
          <section className="loan-card">
            {tiles("method", METHODS, t("productForm.method"), "method")}
            {tiles("frequency", FREQUENCIES, t("productForm.frequency"), "frequency")}
            <div className={`choice-group${isChanged("chargeLabel") ? " is-changed" : ""}`}>
              <span className="label">
                {t("productForm.chargeLabel")}
                {dot("chargeLabel")}
              </span>
              <div className="seg" role="radiogroup" aria-label={t("productForm.chargeLabel")} onKeyDown={radioKeys}>
                {(["service_charge", "interest"] as const).map((c) => (
                  <button key={c} type="button" role="radio" aria-checked={v.chargeLabel === c} tabIndex={v.chargeLabel === c ? 0 : -1} className={v.chargeLabel === c ? "on" : undefined} onClick={() => set("chargeLabel", c)}>
                    {t(`chargeLabel.${c}`)}
                  </button>
                ))}
              </div>
              {wasLine("chargeLabel")}
            </div>
            <div className={`choice-group${isChanged("allocation") ? " is-changed" : ""}`}>
              <span className="label">
                {t("productForm.allocation")}
                {dot("allocation")}
              </span>
              <div className="seg" role="radiogroup" aria-label={t("productForm.allocation")} onKeyDown={radioKeys}>
                {(["interest_first", "principal_first"] as const).map((a) => (
                  <button key={a} type="button" role="radio" aria-checked={v.allocation === a} tabIndex={v.allocation === a ? 0 : -1} className={v.allocation === a ? "on" : undefined} onClick={() => set("allocation", a)}>
                    {t(`allocation.${a}`, { charge: a === "principal_first" ? charge.toLowerCase() : charge })}
                  </button>
                ))}
              </div>
              {isChanged("allocation") ? wasLine("allocation") : <small className="muted">{t("productForm.allocationHint")}</small>}
            </div>
            <div className={`choice-group${isChanged("guarantors") ? " is-changed" : ""}`}>
              <span className="label">
                {t("productForm.guarantors")}
                {dot("guarantors")}
              </span>
              <div className="seg" role="radiogroup" aria-label={t("productForm.guarantors")} onKeyDown={radioKeys}>
                {(["0", "1", "2", "3"] as const).map((g) => (
                  <button key={g} type="button" role="radio" aria-checked={v.guarantors === g} tabIndex={v.guarantors === g ? 0 : -1} className={v.guarantors === g ? "on" : undefined} onClick={() => set("guarantors", g)}>
                    {g === "0" ? t("productForm.noGuarantors") : formatInteger(Number(g), locale)}
                  </button>
                ))}
              </div>
              {err("guarantors") ? (
                <small className="field-error">{err("guarantors")}</small>
              ) : isChanged("guarantors") ? (
                wasLine("guarantors")
              ) : (
                <small className="muted">{t("productForm.guarantorsHint")}</small>
              )}
            </div>
          </section>
          <section className="loan-card form-grid">
            {edit ? (
              <div className="field code-locked">
                <span className="label">{t("productForm.code")}</span>
                <span className="product-code big">{edit.code}</span>
                <small>{t("productEdit.codeLocked")}</small>
              </div>
            ) : (
              text("code", { placeholder: "GL", hint: t("productForm.codeHint"), max: 12 })
            )}
            {text("nameEn", { placeholder: "General loan", max: 80 })}
            {text("nameBn", { placeholder: "সাধারণ ঋণ", lang: "bn", max: 80 })}
            {text("rate", { placeholder: "12", suffix: t("productForm.perYearSuffix"), hint: t("productForm.rateHint") })}
            {text("minAmount", { placeholder: "5,000", money: true })}
            {text("maxAmount", { placeholder: "1,00,000", money: true })}
            {text("maxInstallments", { placeholder: v.frequency === "weekly" ? "46" : "12", hint: t(`productForm.installmentsHint.${v.frequency as "weekly"}`) })}
            {text("fee", { placeholder: edit ? undefined : "1", suffix: "%", hint: t("productForm.feeHint") })}
            {text("lateFine", { placeholder: edit ? undefined : "50", money: true, hint: t("productForm.lateFineHint") })}
            {text("rebate", { placeholder: edit ? undefined : "50", suffix: "%", hint: t("productForm.rebateHint", { charge: charge.toLowerCase() }) })}
          </section>
        </div>

        <aside className="lpf-side">
          {keepCard("keep-side")}
          {edit && (
            <div className="loan-card edit-summary-card lpf-changes">
              <span className="label">{t("productEdit.summary")}</span>
              {changes.length === 0 ? (
                <p className="muted edit-summary-empty">
                  <span aria-hidden="true">✎</span> {t("productEdit.noChanges")}
                </p>
              ) : (
                <ol className="change-list">
                  {changes.map((f) => (
                    <li key={f} className={NAME_ONLY.has(f) ? undefined : "identity"}>
                      <span className="change-field">{t(`productEdit.fields.${f}` as "productEdit.fields.rate")}</span>
                      <span className="change-values">
                        <s>{was(f)}</s>
                        <span aria-hidden="true"> → </span>
                        <span className="sr-only">{t("productEdit.to")}</span>
                        <b>{shown(f, v, charge)}</b>
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )}

          <div className={`loan-card example-card m-${v.method}`}>
            <span className="label">{t("productForm.example")}</span>
            {example ? (
              <>
                <p className="example-lead">{t("productForm.exampleLead", { amount: taka(max!), n: formatInteger(n, locale), count: n, frequency: t(`frequency.${v.frequency as "weekly"}`) })}</p>
                <div className="example-figure">
                  <span>{t("productForm.eachInstallment")}</span>
                  <strong>{taka(example.installment)}</strong>
                </div>
                <dl className="example-rows">
                  <div>
                    <dt>{t("productForm.totalCharge", { label: charge })}</dt>
                    <dd>{taka(example.totalInterest)}</dd>
                  </div>
                  <div>
                    <dt>{t("productForm.totalRepay")}</dt>
                    <dd>{taka(example.totalRepayable)}</dd>
                  </div>
                  {lateFine !== null && lateFine > 0n && (
                    <div>
                      <dt>{t("productForm.lateFineEach")}</dt>
                      <dd>{taka(lateFine)}</dd>
                    </div>
                  )}
                  {feeBp !== null && feeBp > 0 && (
                    <div>
                      <dt>{t("productForm.feeTaken")}</dt>
                      <dd>{taka((max! * BigInt(feeBp) + 5000n) / 10000n)}</dd>
                    </div>
                  )}
                </dl>
                <p className="muted small-note">{t(`methodHint.${v.method as "flat"}`)}</p>
              </>
            ) : (
              <p className="muted">{min !== null && max !== null && min > max ? t("productForm.exampleFixLimits") : t("productForm.exampleEmpty")}</p>
            )}
          </div>

          {edit && changes.length > 0 && (
            <div className={`loan-card reason-section${needsReason ? " is-required" : ""}`}>
              <div className={`field${reasonError ? " has-error" : ""}`}>
                <label htmlFor="reason">
                  {needsReason ? t("productEdit.reasonRequired") : t("productEdit.reasonOptional")}
                  {needsReason && <span className="req"> *</span>}
                </label>
                <textarea
                  id="reason"
                  name="reason"
                  rows={2}
                  maxLength={MAX_REASON}
                  value={reason}
                  placeholder={t("productEdit.reasonPlaceholder")}
                  aria-invalid={reasonError ? true : undefined}
                  aria-describedby={reasonError ? "reason-error" : "reason-hint"}
                  onChange={(ev) => {
                    setReason(ev.target.value);
                    setEdited((prev) => new Set(prev).add("reason"));
                  }}
                />
                {reasonError ? (
                  <small className="field-error" id="reason-error">
                    {reasonError}
                  </small>
                ) : (
                  <small id="reason-hint">{needsReason ? t("productEdit.reasonWhy") : t("productEdit.reasonHint")}</small>
                )}
              </div>
            </div>
          )}

          {!edit && e.form && (
            <p className="form-error lpf-form-error" role="alert" key={state.attempt}>
              {t(`productErrors.${e.form}`)}
            </p>
          )}
          {edit ? (
            <div className="lpf-actions">
              <Link href="/loans#products" className="btn ghost">
                {t("productEdit.cancel")}
              </Link>
              <button className="btn primary" disabled={pending || changes.length === 0}>
                {pending ? (
                  <>
                    <span className="spinner" aria-hidden="true" /> {t("productEdit.saving")}
                  </>
                ) : changes.length > 0 ? (
                  t("productEdit.saveCount", { count: changes.length })
                ) : (
                  t("productEdit.save")
                )}
              </button>
              <span className="sr-only" aria-live="polite">
                {changes.length > 0 ? t("productEdit.changesCount", { count: changes.length }) : ""}
              </span>
            </div>
          ) : (
            <button className="btn primary block" disabled={pending}>
              {pending ? <span className="spinner" aria-hidden="true" /> : <span aria-hidden="true">＋</span>} {t("productForm.save")}
            </button>
          )}
        </aside>
      </form>

      {edit && (
        <dialog
          ref={leaveRef}
          className="leave-dialog lpf-leave"
          aria-labelledby="leave-title"
          onClose={() => leaveTo && stay()}
          onCancel={(ev) => {
            ev.preventDefault();
            stay();
          }}
        >
          <p id="leave-title">{t("productEdit.leaveTitle")}</p>
          <div className="leave-buttons">
            <button type="button" className="btn primary" onClick={stay} autoFocus>
              {t("productEdit.stay")}
            </button>
            <button
              type="button"
              className="btn ghost danger"
              onClick={() => {
                submitting.current = true;
                const to = leaveTo;
                setLeaveTo(null);
                if (to) router.push(to);
              }}
            >
              {t("productEdit.leave")}
            </button>
          </div>
        </dialog>
      )}
    </>
  );
}
