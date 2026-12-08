import { useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";
import { apiClient } from "../../api/client";
import { SectionForbidden } from "../../app/routeGuards";
import { routeMetadata } from "../../app/routeMetadata";
import { Button } from "../../components/ui/Button";
import { Select } from "../../components/ui/Select";
import { StatusBadge } from "../../components/ui/StatusBadge";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { formatDateTime, formatMoney } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Business, Id } from "../../types";
import type { ColleagueSection } from "../../types/identity";
import { useAuth } from "../auth/AuthProvider";

type Doctor = { id: Id; name: string; sections: ColleagueSection[] };
type AppointmentRow = { id: Id; patient: string; branch_label: string; service_name: string | null; start_at: string; end_at: string; status: string };
type PaymentRow = { id: Id; patient: string; branch: string; appointment_id: Id; occurred_at: string; amount: string; currency: string; kind: string };
type RecordRow = { id: Id; patient: string; started_at: string; record_number: string };
type Row = AppointmentRow | PaymentRow | RecordRow;
type RecordDetail = { patient: string; record_number: string; revision: number; content: Record<string, string> };

const apiPath = "/api/dental/colleague-data/";
const pagePath = routeMetadata.colleagueData.path;
const privateQuery = { gcTime: 0, staleTime: 0, refetchOnMount: "always" as const, refetchOnWindowFocus: "always" as const };

export default function ColleagueDataPage() {
  const { business, isLoading } = useActiveBusiness();
  const { user } = useAuth();
  const capability = user?.capabilities?.[String(business?.id)];
  if (isLoading) return <LoadingState scope="page" />;
  if (!user || !business || business.business_type !== "dentistry" || !capability?.colleague_data) return <SectionForbidden />;
  return <ColleagueWorkspace key={`${user.id}:${business.id}`} business={business} userId={user.id} />;
}

function queryString(doctor?: Id | string, section?: ColleagueSection, offset = 0, record?: string) {
  const params = new URLSearchParams();
  if (doctor !== undefined) params.set("doctor", String(doctor));
  if (section) params.set("section", section);
  if (offset) params.set("offset", String(offset));
  if (record) params.set("record", record);
  return params;
}

function ColleagueWorkspace({ business, userId }: { business: Business; userId: Id }) {
  const { t, language } = useI18n();
  const [params, setParams] = useSearchParams();
  const locale = language === "kk" ? "kk-KZ" : language === "en" ? "en-US" : "ru-RU";
  const key = ["colleague-data", business.id, userId];
  const choices = useQuery({
    ...privateQuery, queryKey: key,
    queryFn: async () => (await apiClient.get<{ doctors: Doctor[] }>(apiPath, {
      params: { business_id: business.id },
    })).data.doctors,
  });
  const doctors = choices.data ?? [];
  const requestedDoctor = params.get("doctor");
  const requestedSection = params.get("section");
  const doctor = requestedDoctor ? doctors.find(item => String(item.id) === requestedDoctor) : doctors[0];
  const section = doctor?.sections.find(item => item === (requestedSection ?? doctor.sections[0]));
  const rawOffset = Number(params.get("offset") ?? "0");
  const offset = Number.isSafeInteger(rawOffset) ? Math.max(0, Math.min(10000, rawOffset)) : 0;
  const recordId = params.get("record");
  const canRead = !choices.isError && Boolean(doctor && section && (!recordId || section === "medical_records"));
  const list = useQuery({
    ...privateQuery, enabled: canRead && !recordId, queryKey: [...key, doctor?.id, section, offset],
    queryFn: async () => (await apiClient.get<{ results: Row[]; next_offset: number | null }>(apiPath, {
      params: { business_id: business.id, member_id: doctor?.id, section, offset },
    })).data,
  });
  const detail = useQuery({
    ...privateQuery, enabled: canRead && Boolean(recordId), queryKey: [...key, doctor?.id, section, recordId],
    queryFn: async () => (await apiClient.get<RecordDetail>(apiPath, {
      params: { business_id: business.id, member_id: doctor?.id, section, encounter_id: recordId },
    })).data,
  });

  if (choices.isPending) return <LoadingState scope="page" />;
  if (choices.isError) return <ErrorState error={choices.error} onReadRetry={() => choices.refetch()} />;
  if (!doctor || !section || !canRead) return <SectionForbidden />;
  const date = (value: string) => formatDateTime(value, business.timezone, true, locale);
  const currentParams = queryString(doctor.id, section, offset);

  return <section className="min-w-0 space-y-4 rounded-card border border-platforma-border bg-surface-card p-4 sm:p-5">
    <h1 className="text-xl font-semibold">{t("medical.colleagues.title")}</h1>
    <div className="max-w-sm min-w-0">
      <Select label={t("medical.roles.kind.doctor")} value={String(doctor.id)}
        options={doctors.map(item => ({ value: String(item.id), label: item.name }))}
        onChange={event => setParams(queryString(event.target.value))} />
    </div>
    <nav aria-label={t("medical.colleagues.title")} className="flex flex-wrap gap-2">
      {doctor.sections.map(item => <Link key={item} to={`${pagePath}?${queryString(doctor.id, item)}`}
        aria-current={item === section ? "page" : undefined}
        className={`platforma-focus-ring flex min-h-11 items-center rounded-control border border-platforma-border px-3 text-sm font-semibold ${item === section ? "bg-brand-50 text-brand-700" : "hover:bg-surface-hover"}`}>
        {t(`medical.colleagues.${item}`)}
      </Link>)}
    </nav>
    {recordId ? <div className="space-y-3">
      <Link to={`${pagePath}?${currentParams}`} className="platforma-focus-ring inline-block py-2 text-sm font-semibold text-brand-700">
        {t("medical.colleagues.medical_records")}
      </Link>
      {detail.isPending ? <LoadingState /> : detail.isError ? <ErrorState error={detail.error} onReadRetry={() => detail.refetch()} /> :
        <article className="space-y-3" data-testid="colleague-record">
          <h2 className="font-semibold">{detail.data.patient} — № {detail.data.record_number}</h2>
          <dl className="divide-y divide-platforma-border">
            {Object.entries(detail.data.content).filter(([, value]) => Boolean(value.trim())).map(([field, value]) =>
              <div key={field} className="py-3">
                <dt className="text-sm font-semibold">{t(`medical.clinical.${field}`)}</dt>
                <dd className="mt-1 whitespace-pre-wrap break-words text-sm">{value}</dd>
              </div>)}
          </dl>
        </article>}
    </div> : list.isPending ? <LoadingState /> : list.isError ? <ErrorState error={list.error} onReadRetry={() => list.refetch()} /> :
      <div className="space-y-3" data-testid="colleague-results">
        {!list.data.results.length && <p className="text-sm text-platforma-subtle">{t("medical.colleagues.empty")}</p>}
        <ul className="divide-y divide-platforma-border">
          {list.data.results.map(row => <li key={row.id} className="min-w-0 py-3">
            <h2 className="break-words text-sm font-semibold">{row.patient}</h2>
            {"start_at" in row && <div className="mt-1 flex flex-wrap gap-x-3 text-sm text-platforma-subtle">
              <span>{date(row.start_at)} – {date(row.end_at)}</span>
              <span>{row.branch_label}</span><span>{row.service_name}</span>
              <StatusBadge status={row.status} />
            </div>}
            {"amount" in row && <div className="mt-1 flex flex-wrap gap-x-3 text-sm">
              <span className="font-medium">{row.kind === "refund" ? "−" : ""}{formatMoney(row.amount, row.currency, locale)}</span>
              <span>{date(row.occurred_at)}</span><span>{row.branch}</span>
            </div>}
            {"record_number" in row && <div className="mt-1 flex flex-wrap items-center gap-x-3 text-sm">
              <span>№ {row.record_number}</span><span>{date(row.started_at)}</span>
              <Link className="platforma-focus-ring inline-block py-2 font-semibold text-brand-700"
                to={`${pagePath}?${queryString(doctor.id, section, offset, String(row.id))}`}>
                {t("medical.colleagues.openRecord")}
              </Link>
            </div>}
          </li>)}
        </ul>
        <div className="flex flex-wrap gap-2">
          {offset > 0 && <Button variant="secondary" onClick={() => setParams(queryString(doctor.id, section, Math.max(0, offset - 25)))}>
            {t("medical.colleagues.previous")}
          </Button>}
          {list.data.next_offset !== null && <Button variant="secondary" onClick={() => setParams(queryString(doctor.id, section, list.data.next_offset ?? 0))}>
            {t("medical.colleagues.next")}
          </Button>}
        </div>
      </div>}
  </section>;
}
