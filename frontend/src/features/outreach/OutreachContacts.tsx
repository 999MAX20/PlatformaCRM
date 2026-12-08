import { useMutation, useQuery } from "@tanstack/react-query";
import { FileUp, Search } from "lucide-react";
import { useRef, useState } from "react";
import { Link } from "react-router";

import { getApiFieldErrors } from "../../api/client";
import { outreachWorkspaceApi, type ContactImportPreview } from "../../api/outreach";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { Input } from "../../components/ui/Input";
import { Dialog } from "../../components/ui/Overlay";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useDebouncedValue } from "../../hooks/useDebouncedValue";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { sourceLabel } from "../clients/utils";
import { usePatientRoute } from "../medical/PatientWorkspaceScope";
import { CampaignPager } from "./OutreachAudience";
import { OutreachSourceSelect } from "./OutreachSourceSelect";

const cell = "min-w-0 break-words px-4 py-3 text-start text-sm";
const outcomes = ["new", "existing", "multiple_matches", "duplicate_file", "invalid_number"] as const;

export function OutreachContacts({ businessId, userId, canPreviewImport }: {
  businessId: Id; userId: Id; canPreviewImport: boolean;
}) {
  const { t } = useI18n();
  const patientPath = usePatientRoute();
  const [term, setTerm] = useState("");
  const [source, setSource] = useState("");
  const [showWhatsApp, setShowWhatsApp] = useState(false);
  const [page, setPage] = useState(1);
  const [importOpen, setImportOpen] = useState(false);
  const q = useDebouncedValue(term.trim());
  const list = useQuery({
    queryKey: ["clients", "outreach-contacts", userId, businessId, q, source, page],
    queryFn: ({ signal }) => outreachWorkspaceApi.audience(businessId, {
      q, page, source: source || undefined, client_ids: [], template: null,
    }, signal),
    enabled: !showWhatsApp,
  });
  const synced = useQuery({
    queryKey: ["clients", "outreach-whatsapp-contacts", userId, businessId, q, page],
    queryFn: ({ signal }) => outreachWorkspaceApi.whatsappContacts(businessId, q, page, signal),
    enabled: showWhatsApp,
  });
  const rows = list.data?.clients ?? [];
  const imported = synced.data?.contacts ?? [];
  const activeList = showWhatsApp ? synced : list;
  return <div className="space-y-4">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-2xl font-semibold">{t("outreach.contacts.title")}</h2>
      <div className="flex flex-wrap gap-2">
        {showWhatsApp ? <Button variant="secondary" isLoading={synced.isFetching} onClick={() => void synced.refetch()}>
          {t("common.refresh")}
        </Button> : null}
        {canPreviewImport ? <Button variant="secondary" aria-haspopup="dialog" onClick={() => setImportOpen(true)}>
          <FileUp size={17} aria-hidden="true" />{t("outreach.contacts.import")}
        </Button> : null}
      </div>
    </header>
    <Card variant="outlined" className="min-w-0">
      <div className="grid items-end gap-3 border-b border-platforma-border p-4 md:grid-cols-[minmax(12rem,24rem)_minmax(10rem,13rem)_minmax(10rem,13rem)]">
        <Input aria-label={t("outreach.workspace.searchContacts")} placeholder={t("outreach.workspace.searchContacts")}
          leftIcon={<Search size={17} aria-hidden="true" />} value={term} maxLength={150}
          onChange={event => { setTerm(event.target.value); setPage(1); }} />
        <Select label={t("outreach.contacts.catalog")} value={showWhatsApp ? "whatsapp" : "crm"} options={[
          { value: "crm", label: t("outreach.contacts.crm") }, { value: "whatsapp", label: "WhatsApp Business" },
        ]} onChange={event => { setShowWhatsApp(event.target.value === "whatsapp"); setPage(1); }} />
        {!showWhatsApp ? <OutreachSourceSelect value={source} onChange={value => { setSource(value); setPage(1); }} /> : null}
      </div>
      {activeList.isPending ? <LoadingState /> : activeList.isError ? <div className="p-4">
        <ErrorState error={activeList.error} onReadRetry={() => void activeList.refetch()} />
      </div> : (showWhatsApp ? imported.length : rows.length) ? <table className="block w-full md:table">
        <thead className="sr-only bg-surface-muted text-platforma-subtle md:not-sr-only md:table-header-group">
          <tr>
            <th scope="col" className={cell}>{t("outreach.workspace.contact")}</th>
            <th scope="col" className={cell}>WhatsApp</th>
            {showWhatsApp ? <th scope="col" className={cell}>{t("outreach.contacts.patientMatch")}</th> : <>
              <th scope="col" className={cell}>{t("outreach.workspace.branch")}</th>
              <th scope="col" className={cell}>{t("clients.source")}</th>
            </>}
          </tr>
        </thead>
        <tbody className="block divide-y divide-platforma-border md:table-row-group">
          {showWhatsApp ? imported.map(contact => <tr key={contact.id} className="grid grid-cols-[minmax(0,1fr)_auto] md:table-row">
            <th scope="row" className={`${cell} font-semibold`}>{contact.name || t("outreach.workspace.unnamedRecipient")}</th>
            <td className={`${cell} whitespace-nowrap tabular-nums`}>•••• {contact.whatsapp_tail}</td>
            <td className={`${cell} col-span-2`}>{contact.client_id ? <Link
              className="platforma-focus-ring font-semibold text-brand-700 hover:underline"
              to={patientPath(`/app/clients/${contact.client_id}`)}>{contact.client_name}</Link> : t(
              contact.match_count > 1 ? "outreach.contacts.sharedNumber" : "outreach.contacts.unlinked",
            )}</td>
          </tr>) : rows.map(contact => <tr key={contact.id} className="grid grid-cols-[minmax(0,1fr)_auto] md:table-row">
            <th scope="row" className={cell}><Link className="platforma-focus-ring font-semibold text-brand-700 hover:underline"
              to={patientPath(`/app/clients/${contact.id}`)}>{contact.name || t("outreach.workspace.unnamedRecipient")}</Link></th>
            <td className={`${cell} whitespace-nowrap tabular-nums`}>{contact.whatsapp_tail ? `•••• ${contact.whatsapp_tail}` : "—"}</td>
            <td className={cell}>{contact.branch || "—"}</td>
            <td className={cell}>{sourceLabel(contact.source, t)}</td>
          </tr>)}
        </tbody>
      </table> : <div className="p-4"><EmptyState
        title={t(q || (!showWhatsApp && source) ? "common.noResults" : showWhatsApp ? "outreach.contacts.whatsappEmpty" : "outreach.contacts.empty")}
        description={showWhatsApp && !q ? t("outreach.contacts.whatsappEmptyHint") : undefined} /></div>}
      {activeList.data && (page > 1 || activeList.data.has_more) ? <div className="border-t border-platforma-border px-4 pb-3">
        <CampaignPager page={page} hasMore={activeList.data.has_more} setPage={setPage} />
      </div> : null}
    </Card>
    {canPreviewImport && importOpen ? <ContactImportDialog businessId={businessId} onClose={() => setImportOpen(false)} /> : null}
  </div>;
}

function ContactImportDialog({ businessId, onClose }: { businessId: Id; onClose: () => void }) {
  const { t } = useI18n();
  const [file, setFile] = useState<File>();
  const fileInput = useRef<HTMLInputElement>(null);
  const preview = useMutation({ mutationFn: (upload: File) => outreachWorkspaceApi.previewContactImport(businessId, upload) });
  const fieldError = preview.isError && getApiFieldErrors(preview.error).file?.length;
  return <Dialog title={t("outreach.contacts.import")} open size="lg" onClose={() => { if (!preview.isPending) onClose(); }}
    bodyClassName="space-y-4">
    <p className="text-sm text-platforma-subtle">{t("outreach.contacts.importHint")}</p>
    <form className="flex flex-wrap items-center gap-2" onSubmit={event => {
      event.preventDefault();
      if (file && !preview.isPending) preview.mutate(file);
    }}>
      <input ref={fileInput} type="file" hidden aria-label={t("outreach.contacts.chooseFile")} accept=".csv,.xlsx"
        disabled={preview.isPending} onChange={event => {
          setFile(event.target.files?.[0]);
          preview.reset();
        }} />
      <Button type="button" variant="secondary" disabled={preview.isPending} onClick={() => fileInput.current?.click()}>
        {t("outreach.contacts.chooseFile")}
      </Button>
      <Button type="submit" disabled={!file} isLoading={preview.isPending}>{t("integrations.import.checkFile")}</Button>
      {file ? <span className="basis-full break-all text-sm text-platforma-subtle sm:basis-auto" aria-live="polite">{file.name}</span> : null}
    </form>
    {preview.isError ? <ErrorState error={preview.error} inFlow
      message={fieldError ? t("outreach.contacts.fileError") : undefined} /> : null}
    {preview.data ? <ContactImportResult data={preview.data} /> : null}
  </Dialog>;
}

function ContactImportResult({ data }: { data: ContactImportPreview }) {
  const { t } = useI18n();
  return <section className="space-y-3" aria-label={t("outreach.contacts.importResult")}>
    <p className="text-sm" role="status">{t("outreach.contacts.previewCount", { shown: data.rows.length, total: data.total })}</p>
    <dl className="grid grid-cols-2 gap-2 min-[360px]:grid-cols-3 lg:grid-cols-5">
      {outcomes.map(status => <div key={status} className="min-w-0 rounded-control bg-surface-muted px-3 py-2 text-sm">
        <dt>{t(`outreach.contacts.status.${status}`)}</dt>
        <dd className="font-semibold tabular-nums">{data.counts[status] ?? 0}</dd>
      </div>)}
    </dl>
    <div className="max-h-72 overflow-auto rounded-card border border-platforma-border" tabIndex={0}
      aria-label={t("outreach.contacts.importResult")}>
      <table className="block w-full sm:table">
        <thead className="sr-only bg-surface-muted sm:not-sr-only sm:sticky sm:top-0 sm:table-header-group">
          <tr><th scope="col" className={cell}>{t("outreach.contacts.fileRow")}</th><th scope="col" className={cell}>{t("outreach.workspace.contact")}</th>
            <th scope="col" className={cell}>{t("clients.phone")}</th><th scope="col" className={cell}>{t("outreach.workspace.status")}</th></tr>
        </thead>
        <tbody className="block divide-y divide-platforma-border sm:table-row-group">
          {data.rows.map(row => <tr key={`${row.sheet}:${row.row}`} className="grid grid-cols-[minmax(0,1fr)_auto] sm:table-row">
            <td className={`${cell} order-3 pt-0 text-platforma-subtle sm:pt-3`}>{row.sheet ? `${row.sheet} · ` : ""}{row.row}</td>
            <td className={`${cell} order-1 font-medium sm:font-normal`}>{row.name || "—"}</td>
            <td className={`${cell} order-2 whitespace-nowrap tabular-nums`}>{row.phone_tail ? `•••• ${row.phone_tail}` : "—"}</td>
            <td className={`${cell} order-4 pt-0 sm:pt-3`}><Badge variant={row.status === "new" ? "success" : row.status === "invalid_number" ? "danger" : "neutral"}
              className="whitespace-normal">{t(`outreach.contacts.status.${row.status}`)}</Badge></td>
          </tr>)}
        </tbody>
      </table>
    </div>
  </section>;
}
