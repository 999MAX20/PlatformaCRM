import { X } from "lucide-react";
import { useMutation } from "@tanstack/react-query";
import { useId, useRef } from "react";

import { clientsApi } from "../../api/clients";
import { useActionConfirm } from "../../components/actions/ActionConfirmProvider";
import { ClientForm, type ClientFormHandle } from "../../components/forms/ClientForm";
import { Button } from "../../components/ui/Button";
import { Drawer } from "../../components/ui/Overlay";
import { ErrorState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";

export function OutreachPatientDrawer({ businessId, formState, setFormState, onClose, onCreated, onChoose }: {
  businessId: Id;
  formState: { dirty: boolean; pending: boolean };
  setFormState: (state: { dirty: boolean; pending: boolean }) => void;
  onClose: () => void;
  onCreated: (id: Id) => void;
  onChoose: (id: Id) => Promise<void>;
}) {
  const { t } = useI18n();
  const titleId = useId();
  const confirm = useActionConfirm();
  const confirming = useRef(false);
  const form = useRef<ClientFormHandle>(null);
  const choose = useMutation({ mutationFn: onChoose });
  const pending = formState.pending || choose.isPending;

  async function close() {
    if (pending || confirming.current) return;
    if (form.current?.hasChanges()) {
      confirming.current = true;
      const { confirmed } = await confirm({
        title: t("taskWorkspace.discardTitle"), confirmLabel: t("taskWorkspace.discard"),
        cancelLabel: t("taskWorkspace.keepEditing"), tone: "warning",
      });
      confirming.current = false;
      if (!confirmed) return;
    }
    onClose();
  }

  return <Drawer open size="detail" titleId={titleId} onClose={() => void close()} className="bg-surface-card">
    <header className="flex shrink-0 items-start justify-between gap-3 border-b border-platforma-border p-4 sm:p-5">
      <div>
        <h2 id={titleId} className="text-xl font-semibold">{t("outreach.workspace.addPatient")}</h2>
        <p className="mt-1 text-sm text-platforma-subtle">{t("outreach.workspace.patientDestination")}</p>
      </div>
      <Button variant="ghost" size="sm" aria-label={t("common.close")} disabled={pending} onClick={() => void close()}>
        <X size={18} aria-hidden="true" />
      </Button>
    </header>
      {choose.isError ? <div className="shrink-0 px-4 pt-4 sm:px-5"><ErrorState error={choose.error} /></div> : null}
      <ClientForm businessId={businessId} compactCreate showContactEmail pinActions checkBeforeCreate disabled={choose.isPending} formHandle={form}
        submitLabel={t("outreach.workspace.savePatient")}
        onStateChange={setFormState} onCancel={() => void close()}
        existingClientActionLabel={t("outreach.workspace.chooseExisting")}
        onOpenClient={(id) => choose.mutate(id)}
        onSubmit={async (payload) => onCreated((await clientsApi.create(payload)).id)} />
  </Drawer>;
}
