import { useEffect, useRef, useState } from "react";
import { normalizeAppError } from "../../../api/appError";
import { useActionConfirm } from "../../../components/actions/ActionConfirmProvider";
import { Button } from "../../../components/ui/Button";
import { Modal } from "../../../components/ui/Modal";
import { useI18n } from "../../../lib/i18n";

type Decision = "check" | "leave" | "detached";

export function isUnconfirmedBooking(error: unknown) {
  const result = normalizeAppError(error);
  return result.source === "network" || result.status === 408 || (result.status ?? 0) >= 500 ||
    result.code === "idempotency_conflict";
}

// Hold the original submit promise open. Re-entering the form could re-register a
// patient or generate a new command key. A deliberate check reuses both verbatim.
export function useBookingSaveReview(businessId: number, userId?: number) {
  const { t } = useI18n();
  const confirm = useActionConfirm();
  const pending = useRef<((decision: Decision) => void) | null>(null);
  const scope = useRef<AbortController | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const lifetime = new AbortController();
    scope.current = lifetime;
    setOpen(false);
    return () => {
      lifetime.abort();
      pending.current?.("detached");
      pending.current = null;
    };
  }, [businessId, userId]);

  function decide(decision: Decision) {
    pending.current?.(decision);
    pending.current = null;
    setOpen(false);
  }

  async function leave() {
    const signal = scope.current?.signal;
    const result = await confirm({
      signal, title: t("booking.saveLeaveTitle"), description: t("booking.saveLeaveNote"),
      cancelLabel: t("booking.saveStay"), confirmLabel: t("common.close"), tone: "warning",
    });
    if (!signal?.aborted && result.confirmed) decide("leave");
  }

  const ask = () => new Promise<Decision>(resolve => {
    pending.current = resolve;
    setOpen(true);
  });

  const dialog = open && <Modal open size="md" className="booking-reason-sheet"
    title={t("booking.saveUncertain")} testId="booking-save-check" onClose={() => void leave()} closeOnBackdrop={false}
    footer={<div className="flex flex-wrap justify-between gap-2">
      <Button type="button" variant="secondary" onClick={() => void leave()}>{t("common.close")}</Button>
      <Button type="button" onClick={() => decide("check")}>{t("booking.saveCheck")}</Button>
    </div>}>
    <p className="text-sm" role="status">{t("booking.saveCheckNote")}</p>
  </Modal>;

  return { ask, dialog, scope };
}
