import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  readForm057PreventionSources, type AppointmentClinicalContext, type ClinicalContent, type Form057Prevention,
} from "../../../api/medicalClinical";
import { Select } from "../../../components/ui/Select";
import { ErrorState } from "../../../components/ui/StateViews";
import { formatDateTime } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import { useAuth } from "../../auth/AuthProvider";
import { localeByLanguage } from "../../calendar/calendarConstants";

export function Form057PreventionRead({ content }: { content: ClinicalContent }) {
  const { t } = useI18n();
  const data = content.form_057_prevention;
  if (!data) return null;
  return <section className="space-y-1 rounded-md border border-platforma-border p-3 text-sm">
    <h3 className="font-semibold">{t("medical.form057Prevention.title")}</h3>
    {data.exam && <p>{t(`medical.form057Prevention.${data.exam}`)}</p>}
    {data.need && <p>{t(`medical.form057Prevention.${data.need}`)}</p>}
    {data.completed_here && <p>{t("medical.form057Prevention.completedHere")}</p>}
    {data.completed_for && <p>{t("medical.form057Prevention.completedFor", { id: data.completed_for })}</p>}
  </section>;
}

export function Form057PreventionFields({ context, content, disabled, onChange }: {
  context: AppointmentClinicalContext; content: ClinicalContent; disabled: boolean;
  onChange: (content: ClinicalContent) => void;
}) {
  const { t, language } = useI18n();
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const encounterId = context.encounter!.id;
  const scope = { business_id: context.business_id, patient_id: context.patient.id };
  const sources = useQuery({
    queryKey: ["form-057-prevention-sources", user?.id, scope.business_id, scope.patient_id, encounterId],
    enabled: open, retry: false, gcTime: 0,
    queryFn: ({ signal }) => readForm057PreventionSources(encounterId, scope, signal),
  });
  const data = content.form_057_prevention ?? {};
  const unknown = t("medical.form057Visit.unconfirmed");
  const selected = data.completed_here ? "here" : String(data.completed_for ?? "");
  const options = sources.isError ? [] : sources.data?.results ?? [];
  const chooseSource = [
    { value: "", label: t("medical.form057Prevention.noOutcome") },
    ...(data.need === "required" ? [{ value: "here", label: t("medical.form057Prevention.completedHere") }] : []),
    ...options.map(item => ({
      value: String(item.id),
      label: t("medical.form057Prevention.source", {
        date: formatDateTime(item.started_at, sources.data?.timezone, true, localeByLanguage[language]), id: item.id,
      }),
    })),
  ];
  if (data.completed_for && !options.some(item => item.id === data.completed_for)) {
    chooseSource.push({ value: String(data.completed_for),
      label: t("medical.form057Prevention.completedFor", { id: data.completed_for }) });
  }

  function update(next: Form057Prevention) {
    const result = { ...content };
    if (Object.keys(next).length) result.form_057_prevention = next;
    else delete result.form_057_prevention;
    onChange(result);
  }

  return <details className="rounded-md border border-platforma-border p-3" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer text-sm font-semibold">{t("medical.form057Prevention.title")}</summary>
    <div className="mt-3 space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Select label={t("medical.form057Prevention.exam")} value={data.exam ?? ""} disabled={disabled}
          options={[{ value: "", label: unknown },
            { value: "planned", label: t("medical.form057Prevention.planned") },
            { value: "other", label: t("medical.form057Prevention.other") }]}
          onChange={event => {
            const next = { ...data };
            const value = event.target.value;
            if (value === "planned" || value === "other") next.exam = value;
            else delete next.exam;
            if (value !== "planned") { delete next.need; delete next.completed_here; }
            update(next);
          }} />
        {data.exam === "planned" && <Select label={t("medical.form057Prevention.need")} value={data.need ?? ""} disabled={disabled}
          options={[{ value: "", label: unknown },
            { value: "required", label: t("medical.form057Prevention.required") },
            { value: "not_required", label: t("medical.form057Prevention.not_required") }]}
          onChange={event => {
            const next = { ...data };
            const value = event.target.value;
            if (value === "required" || value === "not_required") next.need = value;
            else delete next.need;
            if (value !== "required") delete next.completed_here;
            update(next);
          }} />}
      </div>
      <Select label={t("medical.form057Prevention.outcome")} value={selected} disabled={disabled} options={chooseSource}
        onChange={event => {
          const next = { ...data };
          const value = event.target.value;
          delete next.completed_here;
          delete next.completed_for;
          if (value === "here") next.completed_here = true;
          else if (value) next.completed_for = Number(value);
          update(next);
        }} />
      {sources.isFetching && <p role="status" className="text-sm">{t("medical.form057Prevention.loadingSources")}</p>}
      {sources.error && <ErrorState error={sources.error} onReadRetry={() => sources.refetch()} retrying={sources.isFetching} />}
    </div>
  </details>;
}
