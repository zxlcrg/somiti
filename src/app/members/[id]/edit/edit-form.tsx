"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { defaultLocale, isLocale } from "@/i18n/config";
import { toBanglaDigits, toLatinDigits } from "@/lib/digits";
import { formatInteger } from "@/lib/format";
import { normalizeBdPhone } from "@/lib/phone";
import { cleanText } from "@/lib/text";
import { updateMemberAction, type EditState } from "./actions";
import { displayValue, EDIT_FIELDS, IDENTITY, type EditFieldName } from "./display";

export type EditValues = Record<(typeof EDIT_FIELDS)[number], string>;

const MAX_REASON = 500;
const FORM_ID = "edit-member-form";

/** A value as the server will save it, so the form counts exactly the changes the server will. */
function normalized(field: string, values: EditValues): string {
  const raw = values[field as keyof EditValues] ?? "";
  if (field === "phone") {
    const v = raw.trim();
    return normalizeBdPhone(v) ?? v;
  }
  if (field === "dateOfBirth") return toLatinDigits(raw.trim());
  if (field === "guardianRelation") {
    const hasGuardian = !!(cleanText(values.guardianNameEn) || cleanText(values.guardianNameBn));
    return hasGuardian ? raw || "father" : "";
  }
  return cleanText(raw);
}

function Field({
  name,
  label,
  error,
  hint,
  changed,
  was,
  onUndo,
  undoLabel,
  wasLabel,
  reasonHint,
  required,
  children,
  after,
}: {
  name: string;
  label: string;
  error?: string;
  hint?: string;
  changed?: boolean;
  was?: string;
  onUndo?: () => void;
  undoLabel: string;
  wasLabel: string;
  /** Shown under a changed identity field: this change will need a reason. */
  reasonHint?: string;
  required?: boolean;
  children: React.ReactNode;
  /** Extra controls under the messages (e.g. "remove NID"). */
  after?: React.ReactNode;
}) {
  return (
    <div className={`field${error ? " has-error" : ""}${changed ? " is-changed" : ""}`}>
      <label htmlFor={name}>
        {label}
        {required && <span className="req"> *</span>}
        {changed && <span className="changed-dot" aria-hidden="true" />}
      </label>
      {children}
      {error && (
        <small className="field-error" id={`${name}-error`}>
          {error}
        </small>
      )}
      {changed ? (
        <small className="was">
          <span>
            {wasLabel}: <b>{was}</b>
          </span>
          {onUndo && (
            <button type="button" className="undo" onClick={onUndo}>
              ↺ {undoLabel}
            </button>
          )}
        </small>
      ) : (
        !error && hint && <small>{hint}</small>
      )}
      {changed && reasonHint && (
        <small className="needs-reason">
          <span aria-hidden="true">✍ </span>
          {reasonHint}
        </small>
      )}
      {after}
    </div>
  );
}

export function EditMemberForm({
  memberId,
  memberNo,
  original,
  revision,
  nidLast4,
  maxBirthDate,
}: {
  memberId: string;
  memberNo: number;
  original: EditValues;
  revision: number;
  nidLast4: string | null;
  maxBirthDate: string;
}) {
  const t = useTranslations("members");
  const raw = useLocale();
  const locale = isLocale(raw) ? raw : defaultLocale;
  const router = useRouter();
  const [state, action, pending] = useActionState<EditState, FormData>(updateMemberAction.bind(null, memberId), {});
  const [v, setV] = useState<EditValues>(() => ({ ...original, ...(state.values as Partial<EditValues>) }));
  const [reason, setReason] = useState(state.values?.reason ?? "");
  const [removeNid, setRemoveNid] = useState(state.values?.removeNid === "1");
  // Checked when the reader leaves the phone box, before any save.
  const [phoneBlurError, setPhoneBlurError] = useState(false);
  // A link the reader asked to follow while changes are unsaved; asks first.
  const [leaveTo, setLeaveTo] = useState<string | null>(null);
  // An error clears once its field is edited; the next save brings back whatever still fails.
  const [edited, setEdited] = useState<Set<string>>(new Set());
  const [seenState, setSeenState] = useState(state);
  if (seenState !== state) {
    setSeenState(state);
    setEdited(new Set());
  }
  const formRef = useRef<HTMLFormElement>(null);
  const leaveRef = useRef<HTMLDialogElement>(null);
  const leaveFrom = useRef<HTMLElement | null>(null);
  const submitting = useRef(false);

  const digits = (s: string) => (locale === "bn" ? toBanglaDigits(s) : s);
  const e = state.errors ?? {};
  const err = (field: keyof typeof e) =>
    e[field] && !edited.has(field) ? t(`errors.${e[field]}` as "errors.invalid") : undefined;
  const tr = (key: string) => t(key as "form.title");
  const show = (field: string, values: EditValues) => displayValue(field, normalized(field, values), locale, tr) ?? t("edit.empty");

  const nidTyped = toLatinDigits(v.nid).replace(/\D/g, "");
  const isChanged = (field: (typeof EDIT_FIELDS)[number]) =>
    field === "nid" ? removeNid || nidTyped.length > 0 : normalized(field, v) !== normalized(field, original);
  const changes = EDIT_FIELDS.filter(isChanged);
  const dirty = changes.length > 0 || reason.trim() !== "";
  const needsReason = changes.some((f) => IDENTITY.has(f));
  const reasonError = e.reason && !edited.has("reason") ? t(`errors.${e.reason}` as "errors.invalid") : undefined;
  const phoneError = err("phone") ?? (phoneBlurError ? t("errors.invalid_phone") : undefined);
  const errorCount = Object.keys(e).filter((k) => !edited.has(k)).length;

  // After a failed save, take the reader to the first problem (or the message at the top).
  useEffect(() => {
    if (!state.attempt) return;
    submitting.current = false;
    // The first wrong field if there is one (the alert at the top still tells screen readers); else the alert.
    const first =
      formRef.current?.querySelector<HTMLElement>(".has-error input:not([type=hidden]), .has-error textarea") ??
      formRef.current?.querySelector<HTMLElement>(".form-error");
    if (!first) return;
    const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    first.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "center" });
    first.focus({ preventScroll: true });
  }, [state.attempt]);

  // Unsaved changes: warn on closing the tab or reloading, and ask before following any link on the page.
  useEffect(() => {
    if (!dirty) return;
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
  }, [dirty]);

  // The leave question is a modal dialog: centred, over any open menu, Esc closes it.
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

  const set = (field: keyof EditValues, value: string) => {
    setV((prev) => ({ ...prev, [field]: value }));
    if (field === "phone") setPhoneBlurError(false);
    const partner: Record<string, string> = { nameBn: "nameEn", guardianNameBn: "guardianNameEn" };
    setEdited((prev) => {
      const next = new Set(prev).add(field);
      if (partner[field]) next.add(partner[field]!);
      return next;
    });
  };
  const undo = (field: keyof EditValues) => () => {
    if (field === "nid") setRemoveNid(false);
    set(field, original[field]);
  };
  const nidWas = nidLast4 ? `•••• ${digits(nidLast4)}` : t("edit.empty");
  const nidNew = removeNid ? t("edit.nidRemoved") : `•••• ${digits(nidTyped.slice(-4))}`;
  const label = (field: EditFieldName) => t(`edit.fields.${field}` as "edit.fields.nameEn");
  const common = (field: (typeof EDIT_FIELDS)[number]) => ({
    name: field,
    changed: isChanged(field),
    was: field === "nid" ? nidWas : show(field, original),
    onUndo: undo(field),
    undoLabel: t("edit.undo"),
    wasLabel: t("edit.was"),
    reasonHint: IDENTITY.has(field) && !reason.trim() ? t("edit.needsReason") : undefined,
    error: err(field),
  });
  const input = (field: keyof EditValues) => ({
    id: field,
    name: field,
    value: v[field],
    onChange: (ev: React.ChangeEvent<HTMLInputElement>) => set(field, ev.target.value),
    "aria-invalid": err(field) ? true : undefined,
    "aria-describedby": err(field) ? `${field}-error` : undefined,
  });

  const formError =
    state.form === "stale"
      ? t("edit.stale")
      : state.form === "member_inactive"
        ? t("edit.inactive")
        : state.form === "not_found"
          ? t("edit.notFound")
          : state.form === "forbidden"
            ? t("noAccess")
            : state.form === "server"
              ? t("errors.server")
              : errorCount > 0
                ? t("edit.fixErrors", { count: errorCount })
                : undefined;

  const relationChanged = changes.includes("guardianRelation");

  return (
    <div className="edit-member">
      <form
        ref={formRef}
        id={FORM_ID}
        action={action}
        className="admit-form"
        noValidate
        onSubmit={() => {
          submitting.current = true;
        }}
      >
        <input type="hidden" name="revision" value={revision} />
        {formError && (
          <p className="form-error" role="alert" tabIndex={-1}>
            <span>{formError}</span>
            {state.form === "stale" && (
              <a href={`/members/${memberId}/edit`} className="btn ghost small" data-leave="ok">
                ⟳ {t("edit.reload")}
              </a>
            )}
          </p>
        )}

        <fieldset className="form-section">
          <legend>
            <span className="step">1</span> {t("form.identity")}
          </legend>
          <div className="grid-2">
            <Field {...common("nameEn")} label={t("form.nameEn")} hint={t("form.nameHint")}>
              <input {...input("nameEn")} autoComplete="off" lang="en" />
            </Field>
            <Field {...common("nameBn")} label={t("form.nameBn")}>
              <input {...input("nameBn")} autoComplete="off" lang="bn" />
            </Field>
          </div>
          <div className="guardian">
            <div className="guardian-head">
              <span className="label">
                {t("form.guardian")}
                {relationChanged && <span className="changed-dot" aria-hidden="true" />}
              </span>
              <div className="segmented" role="radiogroup" aria-label={t("form.guardian")}>
                {(["father", "husband"] as const).map((r) => (
                  <label key={r}>
                    <input
                      type="radio"
                      name="guardianRelation"
                      value={r}
                      checked={(v.guardianRelation || "father") === r}
                      onChange={() => set("guardianRelation", r)}
                    />
                    <span>{t(`form.${r}`)}</span>
                  </label>
                ))}
              </div>
            </div>
            {relationChanged && (
              <small className="was">
                <span>
                  {t("edit.was")}: <b>{show("guardianRelation", original)}</b>
                </span>
                <button type="button" className="undo" onClick={undo("guardianRelation")}>
                  ↺ {t("edit.undo")}
                </button>
              </small>
            )}
            <div className="grid-2">
              <Field {...common("guardianNameEn")} label={t("form.guardianEn")}>
                <input {...input("guardianNameEn")} autoComplete="off" lang="en" />
              </Field>
              <Field {...common("guardianNameBn")} label={t("form.guardianBn")}>
                <input {...input("guardianNameBn")} autoComplete="off" lang="bn" />
              </Field>
            </div>
          </div>
        </fieldset>

        <fieldset className="form-section">
          <legend>
            <span className="step">2</span> {t("form.contact")}
          </legend>
          <div className="grid-2">
            <Field {...common("phone")} error={phoneError} label={t("form.phone")} required hint={t("edit.phoneHint")}>
              <div className={`phone-input${phoneError ? " is-invalid" : ""}`}>
                <span aria-hidden="true">+88</span>
                <input
                  {...input("phone")}
                  aria-invalid={phoneError ? true : undefined}
                  aria-describedby={phoneError ? "phone-error" : undefined}
                  type="tel"
                  inputMode="tel"
                  placeholder={digits("017XX-XXXXXX")}
                  onBlur={() => setPhoneBlurError(!!v.phone.trim() && !normalizeBdPhone(v.phone))}
                />
              </div>
            </Field>
            <Field {...common("address")} label={t("form.address")}>
              <input {...input("address")} autoComplete="off" />
            </Field>
          </div>
          <div className="field">
            <span className="label">
              {t("form.commLocale")}
              {isChanged("commLocale") && <span className="changed-dot" aria-hidden="true" />}
            </span>
            <div className="segmented wide" role="radiogroup" aria-label={t("form.commLocale")}>
              {(["", "en", "bn"] as const).map((l) => (
                <label key={l || "default"}>
                  <input type="radio" name="commLocale" value={l} checked={v.commLocale === l} onChange={() => set("commLocale", l)} />
                  <span>{l ? t(`languages.${l}`) : t("form.somitiDefault")}</span>
                </label>
              ))}
            </div>
            {isChanged("commLocale") && (
              <small className="was">
                <span>
                  {t("edit.was")}: <b>{show("commLocale", original)}</b>
                </span>
                <button type="button" className="undo" onClick={undo("commLocale")}>
                  ↺ {t("edit.undo")}
                </button>
              </small>
            )}
          </div>
        </fieldset>

        <fieldset className="form-section">
          <legend>
            <span className="step">3</span> {t("form.kyc")}
          </legend>
          <div className="grid-2">
            <Field
              {...common("nid")}
              label={nidLast4 ? t("edit.nidNew") : t("form.nid")}
              hint={nidLast4 ? t("edit.nidKeep", { last4: digits(nidLast4) }) : t("form.nidHint")}
              after={
                nidLast4 && (
                  <label className="check-line">
                    <input
                      type="checkbox"
                      name="removeNid"
                      value="1"
                      checked={removeNid}
                      onChange={(ev) => {
                        setRemoveNid(ev.target.checked);
                        if (ev.target.checked) set("nid", "");
                      }}
                    />
                    <span>{t("edit.removeNid")}</span>
                  </label>
                )
              }
            >
              <input
                {...input("nid")}
                value={removeNid ? "" : v.nid}
                disabled={removeNid}
                inputMode="numeric"
                autoComplete="off"
                placeholder={nidLast4 ? nidWas : undefined}
              />
            </Field>
            <Field {...common("dateOfBirth")} label={t("form.dob")} hint={t("edit.dobHint")}>
              <input {...input("dateOfBirth")} type="date" max={maxBirthDate} />
            </Field>
          </div>
        </fieldset>

        {changes.length > 0 && (
          <fieldset className={`form-section reason-section${needsReason ? " is-required" : ""}`}>
            <legend>
              <span className="step">4</span> {needsReason ? t("edit.reasonRequired") : t("edit.reasonOptional")}
            </legend>
            <div className={`field${reasonError ? " has-error" : ""}`}>
              <label htmlFor="reason">
                {t("edit.reason")}
                {needsReason && <span className="req"> *</span>}
              </label>
              <textarea
                id="reason"
                name="reason"
                rows={2}
                maxLength={MAX_REASON}
                value={reason}
                placeholder={t("edit.reasonPlaceholder")}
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
                <small id="reason-hint">{needsReason ? t("edit.reasonWhy") : t("edit.reasonHint")}</small>
              )}
            </div>
          </fieldset>
        )}
      </form>

      <aside className="edit-summary" aria-label={t("edit.summary")}>
        <div className="edit-summary-card">
          <div className="edit-summary-head">
            <span className="preview-label">{t("edit.summary")}</span>
            <span className="member-no">#{formatInteger(memberNo, locale)}</span>
          </div>
          {changes.length === 0 ? (
            <p className="muted edit-summary-empty">
              <span aria-hidden="true">✎</span> {t("edit.noChanges")}
            </p>
          ) : (
            <ol className="change-list">
              {changes.map((f) => (
                <li key={f} className={IDENTITY.has(f) ? "identity" : undefined}>
                  <span className="change-field">{label(f)}</span>
                  <span className="change-values">
                    <s>{f === "nid" ? nidWas : show(f, original)}</s>
                    <span aria-hidden="true"> → </span>
                    <b>{f === "nid" ? nidNew : show(f, v)}</b>
                  </span>
                </li>
              ))}
            </ol>
          )}
          <p className="edit-summary-note">
            <span aria-hidden="true">🛡</span> {t("edit.keptNote")}
          </p>
        </div>
      </aside>

      <dialog
        ref={leaveRef}
        className="leave-dialog"
        aria-labelledby="leave-title"
        onClose={() => leaveTo && stay()}
        onCancel={(ev) => {
          ev.preventDefault();
          stay();
        }}
      >
        <p id="leave-title">{t("edit.leaveTitle")}</p>
        <div className="leave-buttons">
          <button type="button" className="btn ghost danger" onClick={() => {
            submitting.current = true;
            const to = leaveTo;
            setLeaveTo(null);
            if (to) router.push(to);
          }}>
            {t("edit.leave")}
          </button>
          <button type="button" className="btn primary" onClick={stay} autoFocus>
            {t("edit.stay")}
          </button>
        </div>
      </dialog>

      <div className="form-actions edit-actions">
        <Link href={`/members/${memberId}`} className="btn ghost">
          {t("form.cancel")}
        </Link>
        <button form={FORM_ID} className="btn primary" disabled={pending || changes.length === 0}>
          {pending ? (
            <>
              <span className="spinner" aria-hidden="true" /> {t("edit.saving")}
            </>
          ) : changes.length > 0 ? (
            t("edit.saveCount", { count: changes.length })
          ) : (
            t("edit.save")
          )}
        </button>
        <span className="sr-only" aria-live="polite">
          {changes.length > 0 ? t("edit.changesCount", { count: changes.length }) : ""}
        </span>
      </div>
    </div>
  );
}
