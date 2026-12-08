import { useId, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { receptionPrimaryQueryKey, type ReceptionResult } from "../../api/medicalReception";
import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { useI18n } from "../../lib/i18n";
import { ClinicalFollowUp } from "../medical/ClinicalFollowUp";
import type { FormyFollowUpDraft } from "./formyFollowUp";

export function FormyFollowUpCard({ draft, busy, onStatus }: {
  draft: FormyFollowUpDraft;
  busy: boolean;
  onStatus: () => void;
}) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const triggerId = useId();
  const closeControl = useRef<{ close: () => void }>(null);
  const [open, setOpen] = useState(true);
  const [saved, setSaved] = useState<ReceptionResult | null>(null);
  const [error, setError] = useState<"denied" | "stale">();
  const title = t("medical.reception.request");

  function invalidate(reason: "denied" | "stale") {
    setOpen(false);
    setError(reason);
  }

  return <section className="space-y-2 text-sm" aria-label={title} data-testid="formy-follow-up-card">
    {error ? <p role="status">{t(error === "denied" ? "voice.command.denied" : "voice.followUp.stale")}</p>
      : saved ? <>
        <p role="status">{t("medical.reception.sent")} #{saved.id}</p>
        <Button data-focus-return-id={triggerId} variant="secondary" size="sm" disabled={busy} onClick={() => {
          void queryClient.invalidateQueries({ queryKey: receptionPrimaryQueryKey(draft.scope) });
          onStatus();
        }}>
          {t("voice.followUp.status")}
        </Button>
      </> : <Button data-focus-return-id={triggerId} variant="secondary" size="sm" onClick={() => setOpen(true)}>{title}</Button>}
    <Modal open={open} title={title} onClose={() => closeControl.current?.close()} focusReturnId={triggerId}
      closeOnBackdrop={false} size="md" testId="formy-follow-up-dialog"
      backdropClassName="formy-follow-up-backdrop p-3 sm:p-5"
      className="[&>header]:h-auto [&>header]:min-h-16 [&>header]:py-3 [&>header>h2]:whitespace-normal">
      {open && <ClinicalFollowUp scope={draft.scope} revision={draft.revision} planSteps={draft.planSteps}
        initialPeriod={draft.period} closeControl={closeControl} onSaved={setSaved} onClose={() => setOpen(false)}
        onDenied={() => invalidate("denied")} onReload={() => invalidate("stale")} />}
    </Modal>
  </section>;
}
