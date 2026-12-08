import { Plus } from "lucide-react";
import { useEffect, useRef } from "react";

import { Button } from "../../../components/ui/Button";
import { Input } from "../../../components/ui/Input";
import { Modal } from "../../../components/ui/Modal";
import { ErrorState } from "../../../components/ui/StateViews";
import { getApiErrorMessage } from "../../../api/client";
import { useI18n } from "../../../lib/i18n";

export function CreateAgentModal({
  canManage,
  isCreating,
  error,
  name,
  onClose,
  onNameChange,
  onSubmit,
  open,
}: {
  canManage: boolean;
  isCreating: boolean;
  error: unknown;
  name: string;
  onClose: () => void;
  onNameChange: (name: string) => void;
  onSubmit: () => void;
  open: boolean;
}) {
  const { t } = useI18n();
  const nameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    const frameId = window.requestAnimationFrame(() => nameInputRef.current?.focus({ preventScroll: true }));
    return () => window.cancelAnimationFrame(frameId);
  }, [open]);

  return (
    <Modal title={t("aiAgents.newAgentTitle")} open={open} focusReturnId="ai-agent-create"
      className="[&>header]:h-auto [&>header]:min-h-16 [&>header]:py-4 [&>header>h2]:whitespace-normal [&>header>h2]:break-words"
      onClose={() => { if (!isCreating) onClose(); }}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (canManage && !isCreating && name.trim()) onSubmit();
        }}
      >
        {error ? <ErrorState inFlow error={error} message={getApiErrorMessage(error)} /> : null}
        <Input
          ref={nameInputRef}
          autoFocus
          required
          maxLength={255}
          disabled={!canManage || isCreating}
          label={t("aiAgents.agentName")}
          value={name}
          onChange={(event) => onNameChange(event.target.value)}
          placeholder={t("aiAgents.agentNamePlaceholder")}
        />
        <div className="flex justify-center">
          <Button type="submit" variant="primary" disabled={!canManage || !name.trim()} isLoading={isCreating}>
            <Plus aria-hidden="true" size={16} />
            {t("aiAgents.createAgent")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function UnsavedAgentChangesModal({
  isSaving,
  saveError,
  onClose,
  onDiscard,
  onSave,
  open,
}: {
  isSaving: boolean;
  saveError?: React.ReactNode;
  onClose: () => void;
  onDiscard: () => void;
  onSave: () => void;
  open: boolean;
}) {
  const { t } = useI18n();

  return (
    <Modal title={t("aiAgents.unsavedTitle")} open={open} onClose={onClose}>
      <p className="text-sm font-medium leading-6 text-platforma-subtle">{t("aiAgents.unsavedText")}</p>
      {saveError ? <div className="mt-3">{saveError}</div> : null}
      <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="secondary" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button type="button" variant="warning" onClick={onDiscard}>
          {t("actions.discardChanges")}
        </Button>
        <Button type="button" isLoading={isSaving} onClick={onSave}>
          {t("aiAgents.saveAndContinue")}
        </Button>
      </div>
    </Modal>
  );
}
