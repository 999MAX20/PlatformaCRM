import { useState } from "react";
import { getApiErrorMessage } from "../../../api/client";
import { Button } from "../../../components/ui/Button";
import { Input } from "../../../components/ui/Input";
import { Dialog } from "../../../components/ui/Overlay";
import { StatusNotice } from "../../../components/ui/StatusNotice";
import { Textarea } from "../../../components/ui/Textarea";
import type { DuplicateClient, Id } from "../../../types";
import type { Translate } from "../conversationTypes";

type ClientDraft = { full_name: string; phone: string; email: string; notes: string };

export function InboxNewClientDialog({ phone, canEditNotes, pending, errors, duplicates, onClose, onCreate, onLink, t }: {
  phone: string;
  canEditNotes: boolean;
  pending: boolean;
  errors: unknown;
  duplicates: DuplicateClient[];
  onClose: () => void;
  onCreate: (draft: ClientDraft, forceCreate?: boolean) => void;
  onLink: (id: Id) => void;
  t: Translate;
}) {
  const [draft, setDraft] = useState<ClientDraft>({ full_name: "", phone, email: "", notes: "" });
  const [checkedDraft, setCheckedDraft] = useState<ClientDraft | null>(null);
  const hasDuplicate = checkedDraft === draft && duplicates.length > 0;
  return <Dialog open title={t("conversations.createClient")} onClose={() => { if (!pending) onClose(); }} size="md">
    <form className="grid gap-4" onSubmit={event => {
      event.preventDefault();
      if (pending || hasDuplicate || draft.full_name.trim().length < 2) return;
      setCheckedDraft(draft);
      onCreate(canEditNotes ? draft : { ...draft, notes: "" });
    }}>
      <Input label={t("clients.name")} required maxLength={255} autoFocus value={draft.full_name} disabled={pending}
        onChange={event => setDraft(current => ({ ...current, full_name: event.target.value }))} />
      <Input label={t("clients.phone")} type="tel" maxLength={64} value={draft.phone} disabled={pending}
        onChange={event => setDraft(current => ({ ...current, phone: event.target.value }))} />
      <Input label={t("common.email")} type="email" value={draft.email} disabled={pending}
        onChange={event => setDraft(current => ({ ...current, email: event.target.value }))} />
      {canEditNotes && <Textarea label={t("clients.notes")} rows={2} maxLength={2000} value={draft.notes} disabled={pending}
        onChange={event => setDraft(current => ({ ...current, notes: event.target.value }))} />}
      {hasDuplicate && <StatusNotice tone="warning" title={t("clients.duplicateTitle")}
        description={t("clients.duplicateText")} details={duplicates.flatMap(client => {
          const id = client.id;
          return id === null ? [] : [<Button key={id} type="button" variant="secondary" disabled={pending} onClick={() => onLink(id)}>{client.full_name}</Button>];
        })} />}
      {errors ? <StatusNotice tone="danger" title={getApiErrorMessage(errors)} /> : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" disabled={pending} onClick={onClose}>{t("common.cancel")}</Button>
        {hasDuplicate ? <Button type="button" isLoading={pending}
          onClick={() => { if (!pending) onCreate(canEditNotes ? draft : { ...draft, notes: "" }, true); }}>{t("conversations.createSeparateContact")}</Button>
          : <Button type="submit" isLoading={pending} disabled={draft.full_name.trim().length < 2}>{t("conversations.createClient")}</Button>}
      </div>
    </form>
  </Dialog>;
}
