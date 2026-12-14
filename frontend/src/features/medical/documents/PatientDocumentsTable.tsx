import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { medicalDocumentsApi, type DocumentRegistryFilters } from "../../../api/medicalDocuments";
import { CrmDataTable } from "../../../components/crm/CrmDataTable";
import { CrmListToolbar } from "../../../components/crm/CrmListWorkspace";
import { DateRangePicker } from "../../../components/ui/DateRangePicker";
import { Button } from "../../../components/ui/Button";
import { Input } from "../../../components/ui/Input";
import { Select } from "../../../components/ui/Select";
import { ErrorState, ForbiddenState, LoadingState } from "../../../components/ui/StateViews";
import { formatDateTime, todayInTimeZone } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import { useAuth } from "../../auth/AuthProvider";
import { medicalRoleDenied } from "../roles/useMedicalRolePage";
import { documentStateKey } from "./DocumentWorkspace";
import { documentViewerPath } from "./documentViewerRoute";
import { PatientSignatureStatus, registryRefreshInterval } from "./PatientSignatureStatus";
import { RegistryDocumentActions } from "./RegistryDocumentActions";

const states = ["draft", "ready_for_review", "reviewed", "finalized"] as const;
const registryColumns = "lg:grid-cols-[minmax(0,2fr)_minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)_9rem]";
const mobileLabel = "mb-0.5 block text-xs text-platforma-subtle lg:sr-only";

export function PatientDocumentsTable({ businessId, timezone }: { businessId: number; timezone: string }) {
  const { t, language } = useI18n();
  const { user } = useAuth();
  const location = useLocation();
  const [search] = useSearchParams();
  const restored = location.state?.registryFilters as DocumentRegistryFilters | undefined;
  const oldDocumentId = search.get("document");
  const [filters, setFilters] = useState<DocumentRegistryFilters>(() => restored ?? {
    query: oldDocumentId && /^\d{1,16}$/.test(oldDocumentId) ? oldDocumentId : undefined,
  });
  const [input, setInput] = useState(filters);
  const [cursors, setCursors] = useState<Array<number | undefined>>(() => location.state?.registryCursors ?? [undefined]);
  const query = useQuery({
    queryKey: ["medical-document-table", user?.id, businessId, filters, cursors.at(-1)],
    queryFn: ({ signal }) => medicalDocumentsApi.registryList({ business_id: businessId, ...filters, before_id: cursors.at(-1) }, signal),
    retry: false, gcTime: 0,
    refetchInterval: q => q.state.error ? false : registryRefreshInterval(q.state.data),
  });
  const nextCursor = query.data?.next_before_id;
  function apply(next: DocumentRegistryFilters) {
    setFilters(next);
    setCursors([undefined]);
  }
  return <div className="min-w-0 space-y-4" data-testid="medical-documents-table">
    <CrmListToolbar onSubmit={event => { event.preventDefault(); apply(input); }} className="xl:!flex xl:w-full xl:flex-wrap">
      <div className="w-full sm:w-72">
        <Input label={t("medical.registry.documentsSearch")} type="search" maxLength={128} autoComplete="off"
          value={input.query ?? ""} onChange={event => setInput({ ...input, query: event.target.value })} />
      </div>
      <Select label={t("records.status")} value={input.state ?? ""}
        options={[{ value: "", label: t("crmFilters.allStatuses") }, ...states.map(value => ({ value,
          label: t(value === "finalized" ? "medical.registry.documentFinalized" : documentStateKey(value)) }))]}
        onChange={event => setInput({ ...input, state: (event.target.value || undefined) as DocumentRegistryFilters["state"] })} />
      <Select label={t("medical.registry.documentType")} value={input.kind ?? ""}
        options={[{ value: "", label: t("medical.registry.allDocumentTypes") }, { value: "form_058", label: "058/у" },
          { value: "other", label: t("medical.registry.otherDocuments") }]}
        onChange={event => setInput({ ...input, kind: (event.target.value || undefined) as DocumentRegistryFilters["kind"] })} />
      <DateRangePicker label={t("analyticsWorkspace.period")} today={todayInTimeZone(timezone)} allowOpenEnded
        value={{ from: input.date_from ?? "", to: input.date_to ?? "" }}
        onChange={range => setInput({ ...input, date_from: range.from || undefined, date_to: range.to || undefined })} />
      <Button type="submit">{t("medical.registry.apply")}</Button>
      <Button type="button" variant="ghost" onClick={() => { setInput({}); apply({}); }}>{t("common.reset")}</Button>
    </CrmListToolbar>
    {medicalRoleDenied(query.error) ? <ForbiddenState /> : query.isPending ? <LoadingState /> :
      query.error ? <ErrorState error={query.error} inFlow onReadRetry={() => query.refetch()} /> :
      !query.data.results.length ? <p className="entity-empty" role="status">{t("medical.registry.documentsEmpty")}</p> :
      <CrmDataTable footer={
        <nav className="flex flex-wrap items-center justify-between gap-2 border-t border-platforma-border px-3 py-2"
          aria-label={t("pagination.navigation")}>
          <Button type="button" variant="secondary" disabled={cursors.length < 2}
            onClick={() => setCursors(previous => previous.slice(0, -1))}>{t("pagination.previous")}</Button>
          <Button type="button" variant="secondary" disabled={!nextCursor}
            onClick={() => { if (nextCursor) setCursors(previous => [...previous, nextCursor]); }}>{t("pagination.next")}</Button>
        </nav>
      }>
        <ul className="divide-y divide-platforma-border">
          <li aria-hidden className={`hidden gap-3 bg-surface-muted px-3 py-2 text-sm text-platforma-subtle lg:grid ${registryColumns}`}>
            <span>{t("medical.correctionAccess.document")}</span><span>{t("medical.page.encounter")}</span>
            <span>{t("records.status")}</span><span>{t("crmFilters.created")}</span>
            <span className="text-right">{t("medical.registry.documentActions")}</span>
          </li>
          {query.data.results.map(row => <li key={row.version_id}
            className={`grid min-w-0 grid-cols-2 gap-x-3 gap-y-2 px-3 py-3 text-sm lg:items-start ${registryColumns}`}>
            <div className="col-span-2 min-w-0 break-words lg:col-span-1">
              <Link className="entity-text-link platforma-focus-ring inline-block font-semibold underline-offset-4 hover:underline"
                to={documentViewerPath(row.scope, row.version_id, { document: row.document_id })}
                state={{ documentReturnTo: location.pathname + location.search,
                  documentOriginState: { registryFilters: filters, registryCursors: cursors } }}>
                {row.title}
              </Link>
              <p className="text-xs text-platforma-subtle">{row.patient_name}</p>
              <p className="text-xs text-platforma-subtle">#{row.document_id} · {t("medical.templates.version", { revision: row.revision })}</p>
            </div>
            <div className="min-w-0 break-words">
              <span className={mobileLabel}>{t("medical.page.encounter")}</span>
              <time dateTime={row.appointment_at}>{formatDateTime(row.appointment_at, timezone, true, language)}</time>
              <p className="text-xs text-platforma-subtle">{row.branch_name}</p>
            </div>
            <p className="min-w-0 break-words">
              <span className={mobileLabel}>{t("records.status")}</span>
              <span className="patient-state">{t(row.state === "finalized" ? "medical.registry.documentFinalized" : documentStateKey(row.state))}</span>
              <PatientSignatureStatus signature={row.patient_signature} />
            </p>
            <div className="min-w-0 break-words">
              <span className={mobileLabel}>{t("crmFilters.created")}</span>
              <time dateTime={row.created_at}>{formatDateTime(row.created_at, timezone, true, language)}</time>
            </div>
            <RegistryDocumentActions row={row} />
          </li>)}
        </ul>
      </CrmDataTable>}
  </div>;
}
