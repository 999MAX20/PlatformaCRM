import { useEffect, useState } from "react";
import { Search } from "lucide-react";
import { medicalTemplatesApi } from "../../../api/medicalTemplates";
import { getApiErrorMessage } from "../../../api/client";
import { Button } from "../../../components/ui/Button";
import { Input } from "../../../components/ui/Input";
import { Select } from "../../../components/ui/Select";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { useI18n } from "../../../lib/i18n";
import { medicalRoleDenied } from "../roles/useMedicalRolePage";

const labels = {
  "patient.full_name": "medical.fullName", "patient.date_of_birth": "medical.birth",
  "patient.sex": "medical.sex", "patient.address": "medical.address", "patient.iin": "medical.iin",
  "patient.age": "medical.fields.patientAge", "patient.phone": "medical.fields.patientPhone",
  "appointment.service": "medical.fields.bookedService", "appointment.scheduled_at": "medical.fields.scheduledAt",
  "encounter.started_local": "medical.fields.examStarted", "clinical.care_plan": "medical.fields.carePlan",
  "clinical.procedure_items": "medical.fields.procedureItems",
  "clinic.name": "medical.fields.clinicName", "clinic.legal_name": "medical.fields.clinicLegalName",
  "clinic.tax_id": "medical.fields.clinicTaxId", "clinic.address": "medical.fields.clinicAddress",
  "clinic.phone": "medical.fields.clinicPhone", "branch.name": "medical.fields.branchName",
  "branch.address": "medical.fields.branchAddress", "branch.city": "medical.fields.branchCity",
  "branch.phone": "medical.fields.branchPhone", "doctor.full_name": "medical.fields.doctorName",
  "record.number": "medical.clinical.number", "encounter.date": "medical.fields.encounterDate",
  "encounter.time": "medical.fields.encounterTime", "clinical.complaints": "medical.clinical.complaints",
  "clinical.anamnesis": "medical.clinical.anamnesis", "clinical.examination": "medical.clinical.examination",
  "clinical.allergies": "medical.clinical.allergies", "clinical.contraindications": "medical.clinical.contraindications",
  "clinical.diagnosis": "medical.clinical.diagnosis", "clinical.procedures": "medical.clinical.procedures",
  "clinical.plan": "medical.clinical.plan", "clinical.epicrisis": "medical.clinical.epicrisis",
  "clinical.plan_steps": "medical.plan.steps",
  "clinical.recommendations": "medical.clinical.recommendations",
  "clinical.concomitant_conditions": "medical.clinical.concomitant_conditions", "clinical.bite": "medical.clinical.bite",
  "clinical.oral_tissues": "medical.clinical.oral_tissues", "clinical.investigation_results": "medical.clinical.investigation_results",
  "clinic.license": "medical.credentials.license", "doctor.specialty": "medical.credentials.specialty",
  "doctor.position": "medical.credentials.position", "doctor.qualification": "medical.credentials.qualification",
} as const;

export function documentFieldLabel(field: string, t: ReturnType<typeof useI18n>["t"]): string | null {
  if (Object.prototype.hasOwnProperty.call(labels, field)) return t(labels[field as keyof typeof labels]);
  const suffix = "_not_applicable_reason";
  const source = field.slice(0, -suffix.length);
  return field.startsWith("clinical.") && field.endsWith(suffix) && Object.prototype.hasOwnProperty.call(labels, source)
    ? t("medical.clinical.notApplicableReason", { field: t(labels[source as keyof typeof labels]) }) : null;
}

export function useTemplateFields(businessId: number, onDenied: (cause: unknown) => void) {
  const [fields, setFields] = useState<string[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController(); setLoading(true); setError(null); setFields(null);
    void medicalTemplatesApi.fields(businessId, controller.signal).then(result => {
      if (!controller.signal.aborted) setFields(result.fields);
    }).catch(cause => {
      if (!controller.signal.aborted) { if (medicalRoleDenied(cause)) onDenied(cause); else setError(cause); }
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [businessId, attempt, onDenied]);
  return { fields, loading, error, retry: () => setAttempt(value => value + 1) };
}

const sources: Record<string, string> = {
  patient: "sourcePatient", clinic: "sourceClinic", clinical: "sourceClinical", record: "sourceRecord",
  doctor: "sourceDoctor", encounter: "sourceEncounter", branch: "sourceBranch", appointment: "sourceBooking",
};

export function TemplateFields({ catalog, onInsert, disabled }: {
  catalog: ReturnType<typeof useTemplateFields>; onInsert: (field: string) => void; disabled?: boolean;
}) {
  const { t } = useI18n();
  const [selected, setSelected] = useState("patient.full_name");
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const { fields, loading, error, retry } = catalog;
  if (loading) return <LoadingState />;
  if (error) return <ErrorState inFlow message={getApiErrorMessage(error)} action={
    <Button type="button" variant="secondary" onClick={retry}>{t("common.retry")}</Button>} />;
  const choices = (fields ?? []).flatMap(field => {
    const label = documentFieldLabel(field, t);
    const source = t(`medical.editor.${sources[field.split(".")[0]]}`);
    return label ? [{ value: field, label, source }] : [];
  });
  if (!choices.length) return <p role="status" className="text-sm text-platforma-subtle">{t("medical.fields.empty")}</p>;
  const options = choices.filter(item => [item.label, item.source, item.value].some(text => text.toLowerCase().includes(query.trim().toLowerCase())));
  const choice = options.find(option => option.value === selected) ?? options[0];
  return <div className="min-w-0 space-y-2" data-testid="medical-template-fields">
    <div className="flex items-end gap-2">
      <div className="min-w-0 flex-1">
        {searching && <Input autoFocus label={t("medical.editor.filter")} maxLength={128} type="search" value={query}
          onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }} onChange={event => setQuery(event.target.value)} />}
        {choice ? <Select label={t("medical.fields.choose")} options={options} value={choice.value}
          onChange={event => setSelected(event.target.value)} /> : <p role="status" className="pt-2 text-sm">{t("common.noResults")}</p>}
      </div>
      <Button type="button" size="icon" variant="ghost" aria-label={t("medical.editor.filter")} title={t("medical.editor.filter")}
        aria-expanded={searching} onClick={() => { setQuery(""); setSearching(value => !value); }}><Search size={17} aria-hidden /></Button>
      <Button type="button" variant="secondary" className="min-h-11" disabled={!choice || disabled}
        onClick={() => {
          if (!choice) return;
          setSelected(choice.value);
          onInsert(choice.value);
        }}>{t("medical.fields.insert")}</Button>
    </div>
    {choice && <p className="break-words text-xs text-platforma-subtle">{choice.source} / {choice.label}</p>}
  </div>;
}
