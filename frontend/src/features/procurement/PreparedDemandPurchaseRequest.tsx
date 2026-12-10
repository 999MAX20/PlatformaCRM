import { useRef, useState } from "react";
import type { PurchasePreparation } from "../../api/procurement";
import { useCrmConfirm } from "../../components/actions/useCrmConfirm";
import { Modal } from "../../components/ui/Modal";
import { ErrorState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import { useUnsavedEntryWarning } from "../auth/useUnsavedEntryWarning";
import type { RoleDraftState } from "../medical/roles/MedicalRoleCommand";
import { PurchaseForm } from "./PurchaseEntry";

export default function PreparedDemandPurchaseRequest({ business, branch, name, initial, onCreated, onClose }: {
  business: number; branch: number; name: string; initial: PurchasePreparation; onCreated: () => void; onClose: () => void;
}) {
  const { t } = useI18n();
  const confirm = useCrmConfirm();
  const [draft, setDraft] = useState<RoleDraftState>({ dirty: false, pending: false });
  const guard = useRef(draft);
  const [denied, setDenied] = useState<unknown>();
  useUnsavedEntryWarning(draft.dirty || draft.pending);

  async function close() {
    if (guard.current.pending) return;
    if (guard.current.dirty && !(await confirm(t("medical.clinical.discard")))) return;
    if (!guard.current.pending) onClose();
  }

  return <Modal open title={t("procurement.create")} onClose={close} closeOnBackdrop={false} fitVisualViewport>
    {denied ? <ErrorState inFlow error={denied} /> : <>
      <p className="mb-3 text-sm text-platforma-subtle">{t("stock.preparedDemand.requestPreparation")}</p>
      <PurchaseForm businessId={business} context={{ branches: [{ id: branch, name }] }} initial={initial}
        control={{ guard, onDraft: setDraft, onSaved: onClose, onDenied: setDenied }} onResult={onCreated} />
    </>}
  </Modal>;
}
