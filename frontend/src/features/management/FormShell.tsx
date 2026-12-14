import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useActionConfirm } from "../../components/actions/ActionConfirmProvider";
import { DraftGuard } from "../../components/actions/DraftGuard";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { ErrorState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";

export const managementQueryKeys = ["management", "branches", "services", "resources", "branch-configuration", "branch-catalog", "working-hours", "available-slots"];

export function FormShell({ title, onClose, save, children, afterForm, externalPending = false, dirty: controlledDirty = false, localDraftSaved = false, queryKeys = managementQueryKeys, submitLabel, canSubmit = true, errorMessage, onDirtyChange, onPendingChange, fitVisualViewport }: { title: string; onClose: () => void; save: () => Promise<unknown>; children: ReactNode; afterForm?: ReactNode; externalPending?: boolean; dirty?: boolean; localDraftSaved?: boolean; queryKeys?: string[]; submitLabel?: string; canSubmit?: boolean; errorMessage?: (error: unknown) => string | undefined; onDirtyChange?: (dirty: boolean) => void; onPendingChange?: (pending: boolean) => void; fitVisualViewport?: boolean }) {
  const { t } = useI18n();
  const formId = useId();
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(false);
  const savedRef = useRef(false);
  const hasChanges = !saved && !localDraftSaved && (dirty || controlledDirty);
  const confirm = useActionConfirm();
  const cache = useQueryClient();
  const mutation = useMutation({ mutationFn: save, onSuccess: async () => {
    setDirty(false);
    setSaved(true);
    savedRef.current = true;
    await Promise.all(queryKeys.map(key => cache.invalidateQueries({ queryKey: [key] })));
    onClose();
  } });
  const saving = mutation.isPending || externalPending;
  useEffect(() => { onDirtyChange?.(hasChanges); }, [hasChanges, onDirtyChange]);
  useEffect(() => { onPendingChange?.(saving); }, [saving, onPendingChange]);
  useEffect(() => () => { onDirtyChange?.(false); onPendingChange?.(false); }, [onDirtyChange, onPendingChange]);
  const close = async () => {
    if (saving) return;
    if (hasChanges && !(await confirm({ title: t("taskWorkspace.discardTitle"), confirmLabel: t("actions.discardChanges"), tone: "warning" })).confirmed) return;
    onClose();
  };
  return <Modal open title={title} onClose={() => void close()} size="lg" closeOnBackdrop={!saving} fitVisualViewport={fitVisualViewport}
    footer={<div className="flex flex-wrap justify-end gap-2">
      <Button type="button" variant="secondary" disabled={saving} onClick={() => void close()}>{t("common.cancel")}</Button>
      <Button type="submit" form={formId} isLoading={saving} disabled={!canSubmit}>{submitLabel || t("common.save")}</Button>
    </div>}>
    {!onDirtyChange && <DraftGuard dirty={hasChanges} pending={saving} saved={savedRef} />}
    <form id={formId} className="space-y-4" onChange={() => setDirty(true)} onSubmit={event => { event.preventDefault(); if (canSubmit && !saving) mutation.mutate(); }}>
      {mutation.error && <ErrorState inFlow error={mutation.error} message={errorMessage?.(mutation.error)} />}
      <fieldset disabled={saving} className="min-w-0 space-y-4">{children}</fieldset>
    </form>
    {afterForm && <fieldset disabled={mutation.isPending} className="mt-4 min-w-0">{afterForm}</fieldset>}
  </Modal>;
}

export function EntityChoices({ label, options, selected, onChange, empty }: { label: string; options: { id: Id; name: string }[]; selected: Id[]; onChange: (ids: Id[]) => void; empty: string }) {
  const { t } = useI18n();
  const [search, setSearch] = useState("");
  const searchable = options.length > 8;
  const visible = searchable ? options.filter(option => option.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())) : options;
  return <fieldset className="min-w-0"><legend className="mb-2 text-sm font-medium">{label}</legend>
    {searchable && <Input aria-label={`${t("common.search")} · ${label}`} placeholder={t("common.search")} value={search}
      onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) event.preventDefault(); }}
      onChange={event => { event.stopPropagation(); setSearch(event.target.value); }} />}
    {visible.length ? <div className="management-choice-list grid min-w-0 gap-1 sm:grid-cols-2">{visible.map(option => <label key={option.id} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-control px-2 text-sm hover:bg-surface-hover sm:min-h-9">
      <input type="checkbox" className="size-4 shrink-0 accent-brand-600" checked={selected.includes(option.id)} onChange={event => onChange(event.target.checked ? [...selected, option.id] : selected.filter(id => id !== option.id))} />
      <span className="min-w-0 break-words">{option.name}</span>
    </label>)}</div> : <p className="py-2 text-sm text-platforma-subtle">{options.length ? t("common.noResults") : empty}</p>}
  </fieldset>;
}
