import { useSectionQueryFailure } from "../../../components/ui/SectionReadFailure";
import { DateRangePicker } from "../../../components/ui/DateRangePicker";
import { localCalendarDay } from "../../../components/ui/calendarText";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { Link, useLocation, useSearchParams } from "react-router";
import { medicalRecordRegistry, type RegistryFilters } from "../../../api/medicalRecordRegistry";
import { normalizeAppError } from "../../../api/appError";
import { Button } from "../../../components/ui/Button";
import { Input } from "../../../components/ui/Input";
import { Select } from "../../../components/ui/Select";
import { ErrorState, ForbiddenState, LoadingState } from "../../../components/ui/StateViews";
import { formatDateTime } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import { useAuth } from "../../auth/AuthProvider";
import { localeByLanguage } from "../../calendar/calendarConstants";
import { documentViewerPath } from "./documentViewerRoute";

const pageSize = 20;

export function PatientDocumentRegistry({ businessId }: { businessId: number }) {
  const [params] = useSearchParams();
  const [record, version, offset] = ["record", "version", "offset"].map(field => Number(params.get(field)));
  const { t } = useI18n();
  if ([record, version, offset].every(Number.isSafeInteger) && record > 0 && version > 0 && offset >= 0) {
    return <div className="mt-4 space-y-4">
      <Link to="/app/documents/patients" className="entity-text-link platforma-focus-ring">{t("medical.formy.openRegistry")}</Link>
      <ExamList key={`${record}:${version}:${offset}`} businessId={businessId} recordId={record} initialOffset={offset} exactVersion={version} />
    </div>;
  }
  return <RecordDirectory businessId={businessId} />;
}

function RecordDirectory({ businessId }: { businessId: number }) {
  const { t, language } = useI18n();
  const { user } = useAuth();
  const [input, setInput] = useState<RegistryFilters>({});
  const [filters, setFilters] = useState<RegistryFilters>({});
  const [offset, setOffset] = useState(0);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [invalidDates, setInvalidDates] = useState(false);
  const query = useQuery({
    queryKey: ["medical-record-registry", user?.id, businessId, filters, offset],
    retry: false, gcTime: 0,
    queryFn: ({ signal }) => medicalRecordRegistry.records({ business_id: businessId, ...filters, offset }, signal),
  });
  function apply(next: RegistryFilters) {
    const invalid = !!(next.date_from && next.date_to && next.date_from > next.date_to);
    setInvalidDates(invalid);
    if (invalid) return;
    setFilters(next);
    goTo(0);
  }
  function goTo(page: number) {
    setExpanded(null);
    setOffset(page);
  }

  const sectionFailure = useSectionQueryFailure(query);
  if (sectionFailure) return sectionFailure;
  if (normalizeAppError(query.error).status === 403) return <ForbiddenState />;

  return <div className="mt-4 space-y-4">
    <form className="space-y-3" onSubmit={event => { event.preventDefault(); apply(input); }}>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Input label={t("medical.registry.search")} type="search" maxLength={128} autoComplete="off"
          value={input.query ?? ""} onChange={event => setInput({ ...input, query: event.target.value })} />
        <Select label={t("medical.registry.state")} value={input.state ?? ""}
          options={[{ value: "", label: t("medical.registry.all") }, { value: "active", label: t("medical.registry.active") },
            { value: "archived", label: t("medical.registry.archived") }]}
          onChange={event => setInput({ ...input, state: (event.target.value || undefined) as RegistryFilters["state"] })} />
        <DateRangePicker label={t("analyticsWorkspace.period")} today={localCalendarDay()} allowOpenEnded value={{ from: input.date_from ?? "", to: input.date_to ?? "" }} onChange={next => { setInvalidDates(false); setInput({ ...input, date_from: next.from || undefined, date_to: next.to || undefined }); }} />
        {invalidDates && <p role="alert" className="text-sm text-platforma-danger">{t("medical.registry.datesError")}</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit">{t("medical.registry.apply")}</Button>
        <Button type="button" variant="ghost" onClick={() => { setInput({}); apply({}); }}>{t("common.reset")}</Button>
      </div>
    </form>
    {query.isPending ? <LoadingState /> : query.error ? <ErrorState error={query.error} onReadRetry={() => query.refetch({ cancelRefetch: false })} retrying={query.isFetching} /> :
      query.data?.results.length ? <ul className="divide-y divide-platforma-border rounded-card border border-platforma-border">
        {query.data.results.map(record => {
          const open = expanded === record.id;
          const panel = `registry-record-${record.id}`;
          return <li key={record.id}>
            <button type="button" aria-expanded={open} aria-controls={panel}
              onClick={() => setExpanded(open ? null : record.id)}
              className="platforma-focus-ring grid w-full cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 text-left hover:bg-surface-hover">
              <span className="grid min-w-0 gap-1 sm:grid-cols-3 sm:items-center">
                <span className="break-words font-semibold">{record.patient_name}</span>
                <span className="break-words text-sm">058/у · {record.number}</span>
                <span className="text-sm text-platforma-subtle">{t(`medical.registry.${record.state}`)} · <time dateTime={record.opened_at}>
                  {formatDateTime(record.opened_at, undefined, false, localeByLanguage[language])}
                </time></span>
              </span>
              <ChevronDown size={18} aria-hidden="true" className={open ? "rotate-180" : undefined} />
            </button>
            <div id={panel} hidden={!open}>
              {open && record.reservation && <p className="break-words px-4 pt-2 text-sm text-platforma-subtle">
                {t("medical.registry.numberReserved", {
                  number: record.reservation.number,
                  date: formatDateTime(record.reservation.reserved_at, undefined, false, localeByLanguage[language]),
                })} {record.reservation.number !== record.number &&
                  t("medical.registry.numberImported", { number: record.number })}
              </p>}
              {open && <ExamList businessId={businessId} recordId={record.id} from={filters.date_from} to={filters.date_to} />}
            </div>
          </li>;
        })}
      </ul> : <p role="status" className="entity-empty">{t("medical.registry.empty")}</p>}
    <RegistryPagination offset={offset} next={query.data?.next_offset} onChange={goTo} />
  </div>;
}

function ExamList({ businessId, recordId, from, to, initialOffset = 0, exactVersion }: {
  businessId: number; recordId: number; from?: string; to?: string; initialOffset?: number; exactVersion?: number;
}) {
  const { t, language } = useI18n();
  const { user } = useAuth();
  const location = useLocation();
  const [offset, setOffset] = useState(initialOffset);
  const query = useQuery({
    queryKey: ["medical-record-exams", user?.id, businessId, recordId, from, to, offset],
    retry: false, gcTime: 0,
    queryFn: ({ signal }) => medicalRecordRegistry.exams({
      business_id: businessId, record_id: recordId, date_from: from, date_to: to, offset,
    }, signal),
  });
  const results = query.data?.results.filter(exam => !exactVersion || exam.form_058_versions?.some(version => version.version_id === exactVersion));
  return <div className="space-y-3 border-t border-platforma-border px-4 py-3">
    {query.isPending ? <LoadingState /> : query.error ? <ErrorState error={query.error} onReadRetry={() => query.refetch({ cancelRefetch: false })} retrying={query.isFetching} /> :
      results?.length ? <ul className="divide-y divide-platforma-border">
        {results.map(exam => <li key={exam.id} className="space-y-2 py-2">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <div className="min-w-0 break-words">
              <time dateTime={exam.started_at} className="text-sm font-semibold">{formatDateTime(exam.started_at, undefined, true, localeByLanguage[language])}</time>
              <p className="text-sm text-platforma-subtle">{[exam.clinician, exam.branch_name].filter(Boolean).join(" · ")}</p>
            </div>
            <Link className="entity-text-link platforma-focus-ring py-2"
              state={{ examReturnTo: "/app/documents/records" }}
              to={`/app/appointments/${exam.appointment_id}?tab=timeline&exam=${exam.version_id}`}>
              {t("medical.registry.appointment")}
            </Link>
          </div>
          {exam.form_058_versions?.filter(version => !exactVersion || version.version_id === exactVersion).map(version => <div key={version.version_id} className="space-y-2">
            <p className="text-sm">058/у · {t("medical.form058.savedVersion", { revision: version.revision })}</p>
            <Link className="entity-text-link platforma-focus-ring min-h-11"
              to={documentViewerPath({ patient_id: version.patient_id, appointment_id: version.appointment_id, participation_id: version.participation_id }, version.version_id, { form058: true })}
              state={{ documentReturnTo: location.pathname + location.search }}>
              {t("medical.registry.openVersion")}
            </Link>
          </div>)}
        </li>)}
      </ul> : <p role="status" className="text-sm text-platforma-subtle">{t(exactVersion ? "medical.formy.form058NoSaved" : "medical.registry.examsEmpty")}</p>}
    {!exactVersion && <RegistryPagination offset={offset} next={query.data?.next_offset} onChange={setOffset} />}
  </div>;
}

function RegistryPagination({ offset, next, onChange }: { offset: number; next?: number | null; onChange: (offset: number) => void }) {
  const { t } = useI18n();
  if (!offset && next == null) return null;
  return <div className="flex flex-wrap gap-2">
    {offset > 0 && <Button variant="secondary" onClick={() => onChange(Math.max(0, offset - pageSize))}>{t("medical.registry.previous")}</Button>}
    {next != null && <Button variant="secondary" onClick={() => onChange(next)}>{t("medical.registry.next")}</Button>}
  </div>;
}
