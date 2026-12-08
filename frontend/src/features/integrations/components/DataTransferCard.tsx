import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FileUp } from "lucide-react";
import { Link, useNavigate } from "react-router";

import { importWorkspaceApi, importEntities, type ImportEntity, type ImportWorkspace } from "../../../api/importWorkspace";
import { importExportApi } from "../../../api/importExport";
import { Button } from "../../../components/ui/Button";
import { Input } from "../../../components/ui/Input";
import { Modal } from "../../../components/ui/Modal";
import { Select } from "../../../components/ui/Select";
import { ImportErrorNotice } from "../../importWorkspace/ImportErrorNotice";
import { useI18n } from "../../../lib/i18n";
import type { Id } from "../../../types";
import { ConnectionCard } from "./ConnectionCard";

const workspacePath = "/app/integrations/import";

export function DataTransferCard({ businessId }: { businessId: Id }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const title = t("importWorkspace.title");
  const focusId = `data-transfer-${businessId}`;

  return <>
    <ConnectionCard title={title} description={t("integrations.connections.transferUse")} action={t("integrations.connections.openImport")}
      icon={<span className="grid size-11 place-items-center rounded-control bg-brand-50 text-brand-700"><FileUp size={24} /></span>}
      actionId={focusId} onOpen={() => setOpen(true)} />
    {open && <DataTransferDialog businessId={businessId} title={title} focusId={focusId} onClose={() => setOpen(false)} />}
  </>;
}

function DataTransferDialog({ businessId, title, focusId, onClose }: { businessId: Id; title: string; focusId: string; onClose: () => void }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const cache = useQueryClient();
  const [entity, setEntity] = useState<ImportEntity>("clients");
  const [file, setFile] = useState<File | null>(null);
  const draft = useRef<ImportWorkspace | null>(null);
  const uploading = useRef(false);
  const upload = useMutation({
    mutationFn: async ({ source, kind }: { source: File; kind: ImportEntity }) => {
      const workspace = draft.current ?? await importWorkspaceApi.create(businessId);
      draft.current = workspace;
      return importWorkspaceApi.upload(workspace.id, workspace.version, source, kind);
    },
    onSuccess: (workspace) => {
      void cache.invalidateQueries({ queryKey: ["import-workspaces", businessId] });
      void navigate(`${workspacePath}?draft=${workspace.id}`);
    },
    onSettled: () => { uploading.current = false; },
  });
  const template = useMutation({ mutationFn: () => importExportApi.downloadTemplate("clients") });

  return <Modal open title={title} size="sm" focusReturnId={focusId} onClose={() => { if (!uploading.current) onClose(); }}
    footer={<div className="flex flex-wrap justify-end gap-2">
      <Button type="button" variant="secondary" disabled={upload.isPending} onClick={onClose}>{t("common.cancel")}</Button>
      <Button type="submit" form={focusId + "-form"} disabled={!file} isLoading={upload.isPending}>{t("integrations.import.checkFile")}</Button>
    </div>}>
    <form id={focusId + "-form"} className="space-y-4" onSubmit={event => {
      event.preventDefault();
      if (!file || uploading.current) return;
      uploading.current = true;
      upload.mutate({ source: file, kind: entity });
    }}>
      <Select label={t("importWorkspace.entity")} value={entity} disabled={upload.isPending}
        options={importEntities.map(value => ({ value, label: t(`importWorkspace.${value}`) }))}
        onChange={event => { setEntity(event.target.value as ImportEntity); upload.reset(); }} />
      <Input label={t("integrations.connections.file")} type="file" accept=".csv,.xlsx" disabled={upload.isPending}
        className="py-1.5 file:mr-3 file:rounded-control file:border-0 file:bg-surface-muted file:px-3 file:py-1.5 file:font-semibold file:text-platforma-text"
        onChange={event => { setFile(event.target.files?.[0] ?? null); upload.reset(); }} />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        {entity === "clients" && <button type="button" className="platforma-focus-ring rounded-sm font-semibold text-brand-700 underline underline-offset-2"
          disabled={template.isPending || upload.isPending} onClick={() => template.mutate()}>{t("integrations.connections.downloadTemplate")}</button>}
        {!upload.isPending && <Link to={workspacePath} className="rounded-sm font-semibold text-brand-700 underline underline-offset-2">{t("importWorkspace.history")}</Link>}
      </div>
      <p className="text-sm text-platforma-muted">{t("integrations.connections.transferHint")}</p>
      {(upload.error || template.error) && <ImportErrorNotice error={upload.error || template.error} />}
    </form>
  </Modal>;
}
