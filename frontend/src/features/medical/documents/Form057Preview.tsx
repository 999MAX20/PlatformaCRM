import { DateRangePicker } from "../../../components/ui/DateRangePicker";
import { calendarText } from "../../../components/ui/calendarText";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isAxiosError } from "axios";
import { medicalForm057Options, previewMedicalForm057, saveMedicalForm057, type Form057Period } from "../../../api/medicalForm057";
import { Button } from "../../../components/ui/Button";
import { Select } from "../../../components/ui/Select";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { formatDate } from "../../../lib/format";
import { localeByLanguage } from "../../calendar/calendarConstants";
import { useI18n } from "../../../lib/i18n";
import { useAuth } from "../../auth/AuthProvider";
import { form057Period } from "./form057Period";
import { Form057Drafts, form057DraftsKey } from "./Form057Drafts";
import { Form057FillingTable } from "./Form057FillingTable";
import { Form057VisitTable } from "./Form057VisitTable";
import { Form057PreventionTable } from "./Form057PreventionTable";
import { Form057CourseTable } from "./Form057CourseTable";
import { Form057OrthodonticTable } from "./Form057OrthodonticTable";
import { Form057ProstheticTable } from "./Form057ProstheticTable";
import { Form057SurgeryTable } from "./Form057SurgeryTable";

function ChildVisitsCell({ visits, unknown }: { visits?: number; unknown?: number }) {
  const { t } = useI18n();
  return <td className="px-3 py-2 text-right tabular-nums">
    {visits === undefined || unknown === undefined ? "—" : <>
      <span>{unknown ? "≥" : ""}{visits}</span>
      {unknown > 0 && <span className="block text-xs font-normal text-platforma-muted">
        {t("medical.registry.form057UnknownAge", { count: unknown })}
      </span>}
    </>}
  </td>;
}

export function Form057Preview({ businessId, today, timezone = "UTC", initialPeriod }: { businessId: number; today: string; timezone?: string; initialPeriod?: Form057Period }) {
  const { t, language } = useI18n();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [input, setInput] = useState<Form057Period>(initialPeriod ?? { date_from: "", date_to: "" });
  const [period, setPeriod] = useState<Form057Period | null>(null);
  const options = useQuery({
    queryKey: ["medical-form-057-options", user?.id, businessId, input.branch_id], retry: false, gcTime: 0,
    queryFn: ({ signal }) => medicalForm057Options(businessId, input.branch_id, signal),
  });
  const query = useQuery({
    queryKey: ["medical-form-057-preview", user?.id, businessId, period],
    enabled: period !== null && options.isSuccess, retry: false, gcTime: 0,
    queryFn: ({ signal }) => previewMedicalForm057(businessId, period!, signal),
  });
  const save = useMutation({
    mutationFn: ({ selectedPeriod, snapshot }: { selectedPeriod: Form057Period; snapshot: string }) =>
      saveMedicalForm057(businessId, selectedPeriod, snapshot),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: form057DraftsKey(user?.id, businessId) }),
  });

  const busy = query.fetchStatus !== "idle";
  const retry = () => query.refetch({ cancelRefetch: false });
  const validPeriod = form057Period(input.date_from, input.date_to);
  const canCalculate = options.isSuccess && !!options.data.branches.length && !!validPeriod && !options.isFetching;
  const showChildVisits = query.data?.total_child_visits !== undefined;
  const isCurrentSave = save.variables?.snapshot === query.data?.snapshot;
  const stale = isCurrentSave && isAxiosError(save.error) && save.error.response?.status === 409;

  return <div className="mt-4 space-y-4">
    {options.isPending ? <LoadingState /> : options.error ? <ErrorState error={options.error}
      onReadRetry={() => options.refetch({ cancelRefetch: false })} retrying={options.isFetching} /> : null}
    {options.isSuccess && <form className="flex flex-wrap items-end gap-3" onSubmit={event => {
      event.preventDefault();
      if (busy || !canCalculate) return;
      const doctorId = input.doctor_id ?? options.data.default_doctor_id;
      if (period?.date_from === input.date_from && period.date_to === input.date_to &&
          period.branch_id === input.branch_id && period.doctor_id === doctorId) void retry();
      else setPeriod({ ...input, doctor_id: doctorId });
    }}>
      <Select label={t("medical.registry.form057Branch")} value={String(input.branch_id ?? "")}
        options={[{ value: "", label: t("medical.registry.form057AllBranches") },
          ...options.data.branches.map(branch => ({ value: String(branch.id), label: branch.name }))]}
        onChange={event => { setInput({ ...input, branch_id: Number(event.target.value) || undefined, doctor_id: undefined }); setPeriod(null); }} />
      <Select label={t("medical.roles.kind.doctor")} value={String(input.doctor_id ?? options.data.default_doctor_id)}
        options={options.data.doctors.map(doctor => ({ value: String(doctor.id), label: doctor.name }))}
        onChange={event => { setInput({ ...input, doctor_id: Number(event.target.value) }); setPeriod(null); }} />
      <DateRangePicker label={t("analyticsWorkspace.period")} today={today} allowClear={false} value={{ from: input.date_from, to: input.date_to }}
        onChange={next => {
          if (next.from === input.date_from && next.to === input.date_to) return;
          setInput({ ...input, date_from: next.from, date_to: next.to });
          setPeriod(null);
        }} />
      <Button type="submit" isLoading={busy} disabled={!canCalculate}>{t("medical.registry.form057Preview")}</Button>
      {input.date_from && input.date_to && !validPeriod && <p role="alert" className="w-full text-sm text-platforma-danger">{t("medical.registry.form057PeriodLimit")}</p>}
    </form>}
    {period && options.isSuccess && (query.isPending ? <LoadingState /> : query.error
      ? <ErrorState error={query.error} onReadRetry={retry} retrying={busy} />
      : query.data && <div className="space-y-3">
        <p className="text-sm"><time dateTime={period.date_from}>{calendarText(period.date_from)}</time> – <time dateTime={period.date_to}>{calendarText(period.date_to)}</time></p>
        {!!query.data.branch_unverified_visits && <p role="status" className="rounded-md border border-platforma-border px-3 py-2 text-sm">
          {t("medical.registry.form057UnverifiedVisits", { count: query.data.branch_unverified_visits })}
        </p>}
        {query.data.rows.length ? <table className="w-full text-left text-[13px] leading-5">
          <thead><tr className="border-b border-platforma-border">
            <th scope="col" className="px-3 py-2">{t("medical.registry.form057Day")}</th>
            <th scope="col" className="px-3 py-2 text-right">{t("medical.registry.form057Visits")}</th>
            {showChildVisits && <th scope="col" className="px-3 py-2 text-right">{t("medical.registry.form057ChildVisits")}</th>}
          </tr></thead>
          <tbody>{query.data.rows.map(row => <tr key={row.date} className="border-b border-platforma-border">
            <td className="px-3 py-2 tabular-nums"><time dateTime={row.date}>{formatDate(row.date, "UTC", localeByLanguage[language])}</time></td>
            <td className="px-3 py-2 text-right tabular-nums">{row.visits}</td>
            {showChildVisits && <ChildVisitsCell visits={row.child_visits} unknown={row.unknown_age_visits} />}
          </tr>)}</tbody>
          <tfoot><tr className="font-semibold">
            <th scope="row" className="px-3 py-2">{t("medical.registry.form057Total")}</th>
            <td className="px-3 py-2 text-right tabular-nums">{query.data.total_visits}</td>
            {showChildVisits && <ChildVisitsCell visits={query.data.total_child_visits} unknown={query.data.total_unknown_age_visits} />}
          </tr></tfoot>
        </table> : <p role="status">{t("medical.registry.form057Empty")}</p>}
        <Form057VisitTable data={query.data.visit_statistics} />
        <Form057FillingTable data={query.data.fillings} sources={query.data.filling_sources} />
        <Form057PreventionTable data={query.data.prevention} />
        <Form057CourseTable data={query.data.courses} />
        <Form057SurgeryTable data={query.data.surgery} />
        <Form057OrthodonticTable data={query.data.orthodontics} />
        <Form057ProstheticTable data={query.data.prosthetics} />
        {query.data.can_save && <div className="flex flex-wrap items-center gap-3">
          <Button type="button" isLoading={save.isPending} disabled={busy || stale || (isCurrentSave && save.isSuccess)}
            onClick={() => save.mutate({ selectedPeriod: period, snapshot: query.data.snapshot })}>
            {t("medical.registry.form057SavePdf")}
          </Button>
          {isCurrentSave && save.isSuccess && <span role="status" className="text-sm">{t("medical.registry.form057Saved")}</span>}
        </div>}
        {isCurrentSave && save.isError && (stale
          ? <p role="alert" className="text-sm text-platforma-danger">{t("medical.registry.form057Stale")}</p>
          : <ErrorState error={save.error} />)}
      </div>)}
    <Form057Drafts userId={user?.id} businessId={businessId} timezone={timezone} />
  </div>;
}
