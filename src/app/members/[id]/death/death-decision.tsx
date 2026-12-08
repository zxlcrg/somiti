"use client";

import { startTransition, useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import {
  approveDeathAction,
  cancelDeathAction,
  rejectDeathAction,
  type DeathDecisionState,
} from "./actions";

/** Approve / reject a death settlement for a second officer; withdraw for the one who recorded it. */
export function DeathDecision({
  memberId,
  settlementId,
  isRequester,
  amountLabel,
}: {
  memberId: string;
  settlementId: string;
  isRequester: boolean;
  /** What approval pays out; null when nothing is left to pay. */
  amountLabel: string | null;
}) {
  const t = useTranslations("members.death");
  const [approveState, approve, approving] = useActionState<DeathDecisionState>(
    approveDeathAction.bind(null, memberId, settlementId),
    {},
  );
  const [rejectState, reject, rejecting] = useActionState<DeathDecisionState, FormData>(
    rejectDeathAction.bind(null, memberId, settlementId),
    {},
  );
  const [cancelState, cancel, cancelling] = useActionState<DeathDecisionState>(
    cancelDeathAction.bind(null, memberId, settlementId),
    {},
  );
  const [rejectOpen, setRejectOpen] = useState(false);
  const busy = approving || rejecting || cancelling;
  const error = approveState.error ?? rejectState.error ?? cancelState.error;

  if (isRequester) {
    return (
      <div className="exit-decision">
        <p className="muted small">{t("selfNote")}</p>
        <button type="button" className="btn ghost" disabled={busy} onClick={() => startTransition(() => cancel())}>
          {cancelling ? <span className="spinner dark" aria-hidden="true" /> : null} {t("cancel")}
        </button>
        {error && (
          <p className="form-error" role="alert" key={cancelState.attempt}>
            {t(`errors.${error}` as "errors.server")}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="exit-decision">
      {!rejectOpen ? (
        <>
        <p className="death-check small">🔎 {t("checkPapers")}</p>
        <div className="exit-buttons">
          <button type="button" className="btn primary" disabled={busy} onClick={() => startTransition(() => approve())}>
            {approving ? <span className="spinner" aria-hidden="true" /> : "✓"} {amountLabel ? t("approve", { amount: amountLabel }) : t("approveNothing")}
          </button>
          <button type="button" className="btn ghost danger-outline" disabled={busy} onClick={() => setRejectOpen(true)}>
            {t("reject")}
          </button>
        </div>
        </>
      ) : (
        <form
          className="reject-form"
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            startTransition(() => reject(data));
          }}
        >
          <label htmlFor="death-reject-note">{t("rejectNote")}</label>
          <textarea id="death-reject-note" name="note" rows={2} placeholder={t("rejectPlaceholder")} autoFocus />
          <div className="exit-buttons">
            <button type="submit" className="btn danger" disabled={busy}>
              {rejecting ? <span className="spinner" aria-hidden="true" /> : null} {t("confirmReject")}
            </button>
            <button type="button" className="btn ghost" disabled={busy} onClick={() => setRejectOpen(false)}>
              {t("keep")}
            </button>
          </div>
        </form>
      )}
      {error && (
        <p className="form-error" role="alert" key={`${approveState.attempt}-${rejectState.attempt}`}>
          {t(`errors.${error}` as "errors.server")}
        </p>
      )}
    </div>
  );
}
