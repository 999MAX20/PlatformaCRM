import { useCrmConfirm } from "../../components/actions/useCrmConfirm";
import axios from "axios";
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { clinicalFields, medicalClinicalApi, type AppointmentClinicalContext, type ClinicalField, type EncounterCompletion as Completion } from "../../api/medicalClinical";
import { getApiErrorMessage } from "../../api/client";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import { useAuth } from "../auth/AuthProvider";
import { medicalRoleDenied } from "./roles/useMedicalRolePage";

import { hasPermission } from "../../lib/permissions";
import { CompletionCheck, type CompletionDraft } from "../dentalWorkspace/CompletionCheck";

export function EncounterCompletion({ context, onBack, onCompleted, onDenied, closeControl, onOpenDocuments, draft }: {
  draft?: CompletionDraft;
  onOpenDocuments?: (target: boolean | number) => void;
  closeControl?: Ref<{ close: () => void }>;
  context: AppointmentClinicalContext; onBack: (field?: ClinicalField) => void; onCompleted: (versionId: number) => void; onDenied: (cause: unknown) => void;
}) {
  const confirmCrm = useCrmConfirm();
  const { t } = useI18n();
  const { user } = useAuth();
  const navigate = useNavigate();
  const [value, setValue] = useState<Completion | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reason, setReason] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState(false);
  const [conflict, setConflict] = useState(false);
  const orthodonticConflict = axios.isAxiosError(error) &&
    error.response?.data?.errors?.form_057_orthodontics === "enrollment_unavailable";
  const busy = useRef(false);
  const request = useRef<{ fingerprint: string; key: string } | null>(null);
  const controller = useRef(new AbortController());
  const heading = useRef<HTMLHeadingElement>(null);
  const { business_id, appointment, encounter, patient } = context;
  const form058 = useQuery({
    queryKey: ["form058-completion", user?.id, business_id, patient.id, appointment.id, encounter!.id, attempt],
    enabled: !!value, retry: false, gcTime: 0, refetchOnWindowFocus: false, networkMode: "always",
    queryFn: ({ signal }) => medicalClinicalApi.form058Readiness(encounter!.id, {
      business_id, patient_id: patient.id, appointment_id: appointment.id,
    }, signal),
  });
  const form058OnlyMissing = (form058.data?.missing_fields ?? []).filter(key =>
    !value?.missing_fields.some(field => key === `clinical.${field}`));
  const close = async (action = onBack) => {
    if (!busy.current && (!reason || (await confirmCrm(t("medical.clinical.discard"))))) action();
  };
  useImperativeHandle(closeControl, () => ({ close: () => void close() }));
  useEffect(() => { heading.current?.focus(); }, []);
  useEffect(() => {
    const active = new AbortController(); controller.current = active;
    setValue(null); setError(null); setConflict(false);
    medicalClinicalApi.completion(context.encounter!.id, { business_id: context.business_id, patient_id: context.patient.id }, active.signal)
      .then(data => { if (!active.signal.aborted) setValue(data); })
      .catch(cause => { if (!active.signal.aborted) { if (medicalRoleDenied(cause)) onDenied(cause); else setError(cause); } });
    return () => active.abort();
  }, [context, attempt, onDenied]);
  async function complete(event: React.FormEvent) {
    event.preventDefault();
    if (!value?.ready || form058.isPending || busy.current || conflict || !context.actions.complete ||
      (draft && (draft.dirty || draft.saving || draft.conflict || draft.revision !== value.revision)) ||
      (value.early && !reason.trim())) return;
    const payload = { business_id: context.business_id, patient_id: context.patient.id,
      expected_revision: value.revision, expected_appointment_updated_at: value.appointment_updated_at, reason };
    const fingerprint = JSON.stringify(payload);
    if (request.current?.fingerprint !== fingerprint) request.current = { fingerprint, key: crypto.randomUUID() };
    busy.current = true; setPending(true); setError(null);
    const signal = controller.current.signal;
    try {
      const result = await medicalClinicalApi.complete(context.encounter!.id, payload, request.current.key, signal);
      if (!signal.aborted) onCompleted(result.version_id);
    } catch (cause) {
      if (!signal.aborted) {
        if (medicalRoleDenied(cause)) onDenied(cause);
        else { setError(cause); if (axios.isAxiosError(cause) && cause.response?.status === 409) setConflict(true); }
      }
    } finally { busy.current = false; if (!signal.aborted) setPending(false); }
  }
  if (draft) return <CompletionCheck context={context} draft={draft} value={value} pending={pending}
    conflict={conflict} printPending={form058.isPending} openDocument={onOpenDocuments}
    error={error ? orthodonticConflict ? t("medical.form057Ortho.enrollConflict")
      : conflict ? t("medical.clinical.conflict") : getApiErrorMessage(error) : undefined}
    onBack={onBack} complete={complete} reason={reason} setReason={setReason}
    refresh={() => { setValue(null); setAttempt(n => n + 1); }}
    printCheck={value && !medicalRoleDenied(form058.error) && (form058.isPending || form058.isError || !form058.data.ready) ?
      (guard, refresh) => <details className="print-gaps"><summary className="hint">{t(form058.isPending || form058.isError ? "dental.page.print058" : "dental.page.printGaps")}</summary>
        {form058.isPending ? <p role="status">{t("common.loading")}</p> :
          form058.isError ? <p>{t("medical.form058.completionUnavailable")}</p> : <>
          <p className="hint">{t("dental.page.finishNotice")}</p>
          {form058OnlyMissing.map(key => {
            const [group, field] = key.split(".");
            const clinical = group === "clinical" ? clinicalFields.find(name => name === field) : undefined;
            const other = group === "patient" && patientFieldLabels.get(field);
            const label = clinical ? t(`medical.clinical.${clinical}`) : other ? t(other) :
              t(field === "doctor" ? "medical.form058.authorMissing" : "medical.form058.recordMissing");
            const canProfile = other && hasPermission(user, business_id, "clients") &&
              user?.capabilities?.[String(business_id)]?.medical_workspace?.patient_data;
            return clinical || canProfile ? <button className="act link" key={key} type="button"
              disabled={pending || draft.saving} onClick={() => guard(() => {
                onBack(clinical);
                if (other) navigate("/app/patients/" + patient.client_id + "/patient-data?v=" + appointment.id +
                  "&via=visit&from058=visit&branch=" + appointment.branch_id + "#patient-field-" + field);
              })}>{label}</button> : <small key={key}>{label}</small>;
          })}
        </>}
        {refresh}
      </details> : undefined} />
  return <section className="min-w-0 space-y-4" data-testid="encounter-completion">
    {!closeControl && <h2 ref={heading} tabIndex={-1} className="text-base font-semibold">{t("medical.completion.title")}</h2>}
    {error ? <ErrorState inFlow error={error} message={orthodonticConflict ? t("medical.form057Ortho.enrollConflict")
      : conflict ? t("medical.clinical.conflict") : getApiErrorMessage(error)} /> : null}
    {!value && !error ? <LoadingState /> : null}
    {value ? <>
      <p className="text-sm">{t(value.ready ? "medical.completion.ready" : "medical.completion.missing")}</p>
      {value.missing_fields.length ? <ul className="flex flex-wrap gap-1.5">{value.missing_fields.map(field => <li key={field} className="max-w-full">
        <Button type="button" size="sm" variant="secondary" onClick={() => void close(() => onBack(field))}>
          {t(`medical.clinical.${field}`)}
        </Button>
      </li>)}</ul> : null}
      {value.documents.length ? <ul className="space-y-2 text-sm">{value.documents.map(document => <li key={`${document.kind_id}:${document.version_id}`} className="break-words">
        <span className="font-medium">{document.name}</span> — {t(document.ready ? "medical.completion.documentReady" : "medical.completion.documentMissing")}
        {onOpenDocuments && !document.ready ? (
          <Button type="button" variant="secondary" className="mt-2 block"
            onClick={() => void close(() => onOpenDocuments(document.version_id ?? true))}>
            {t(document.version_id ? "common.open" : "medical.documents.create")}
          </Button>
        ) : null}
      </li>)}</ul> : null}
      {!medicalRoleDenied(form058.error) && <section className="space-y-2 rounded-control border border-platforma-border p-3" aria-label={t("medical.form058.checkTitle")}>
        <h3 className="text-sm font-semibold">{t("medical.form058.checkTitle")}</h3>
        {form058.isPending ? <p role="status" className="text-sm">{t("common.loading")}</p>
          : form058.isError ? <p role="status" className="text-sm">{t("medical.form058.completionUnavailable")}</p>
          : form058.data.ready ? <p className="text-sm">{t("medical.form058.checkPassed")}</p>
          : <>
            <p className="text-sm">{t(form058OnlyMissing.length ? "medical.form058.completionMissing" : "medical.form058.completionSharedMissing")}</p>
            <ul className="flex flex-wrap gap-1.5">
              {form058OnlyMissing.map(key => {
                const [group, field] = key.split(".");
                const clinicalField = group === "clinical" ? clinicalFields.find(item => item === field) : undefined;
                const patientLabel = group === "patient" ? patientFieldLabels.get(field) : undefined;
                const label = clinicalField ? t(`medical.clinical.${clinicalField}`) : patientLabel ? t(patientLabel)
                  : t(field === "doctor" ? "medical.form058.authorMissing" : "medical.form058.recordMissing");
                return <li key={key} className="max-w-full">
                  {clinicalField || patientLabel ? <Button type="button" size="sm" variant="secondary" disabled={pending}
                    onClick={() => void close(() => {
                      onBack(clinicalField);
                      if (patientLabel) navigate(`/app/patients/${patient.client_id}/patient-data#patient-field-${field}`);
                    })}>{label}</Button> : <span className="text-sm">{label}</span>}
                </li>;
              })}
            </ul>
          </>}
      </section>}
      {value.ready ? <form onSubmit={event => void complete(event)} className="space-y-4">
        {value.early ? <Input label={t("medical.completion.earlyReason")} value={reason} required maxLength={500} disabled={pending || conflict}
          onChange={event => setReason(event.target.value)} /> : null}
        <Button type="submit" size="lg" isLoading={pending} disabled={form058.isPending || conflict || value.early && !reason.trim()}>{t("medical.completion.confirm")}</Button>
      </form> : null}
    </> : null}
    <div className="flex flex-wrap gap-2">
      <Button type="button" size="lg" variant="secondary" disabled={pending} onClick={() => void close()}>{t("medical.completion.back")}</Button>
      <Button type="button" size="lg" variant="secondary" disabled={pending}
        onClick={() => { setValue(null); setAttempt(n => n + 1); }}>{t("medical.clinical.reload")}</Button>
    </div>
  </section>;
}

const patientFieldLabels = new Map([
  ["iin", "medical.iin"], ["full_name", "medical.fullName"], ["date_of_birth", "medical.birth"],
  ["sex", "medical.sex"], ["address", "medical.address"],
]);
