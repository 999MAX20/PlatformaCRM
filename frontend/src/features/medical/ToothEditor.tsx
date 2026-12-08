import { useCrmConfirm } from "../../components/actions/useCrmConfirm";
import { useEffect, useId, useImperativeHandle, useRef, useState, type Ref } from "react";
import axios from "axios";
import { Check, ChevronDown, CircleDot } from "lucide-react";
import { ActionMenu } from "../../components/ui/ActionMenu";
import { medicalClinicalApi, type AppointmentClinicalContext } from "../../api/medicalClinical";
import { medicalToothApi, toothStatuses, type ToothStatus, type ToothSurfaceOptions, type ToothObservation } from "../../api/medicalTooth";
import { getApiErrorMessage } from "../../api/client";
import { Button } from "../../components/ui/Button";
import { Textarea } from "../../components/ui/Textarea";
import { Select } from "../../components/ui/Select";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import { useUnsavedEntryWarning } from "../auth/useUnsavedEntryWarning";
import type { ClinicalDraftControl } from "./ClinicalDraftForm";
import "./appointmentReference.css";

export function ToothEditor({ context, tooth, revisions, control, onSaved, onDenied, onReload, compact = false, initial, onDirtyChange, statusMenu }: {
  statusMenu?: { anchor: HTMLElement; sequence: number };
  compact?: boolean; initial?: ToothObservation; onDirtyChange?: (dirty: boolean) => void;
  context: AppointmentClinicalContext; tooth: number; revisions: ReadonlyMap<string, number>; control: Ref<ClinicalDraftControl>;
  onSaved: () => void; onDenied: (cause: unknown) => void; onReload: () => void;
}) {
  const confirmCrm = useCrmConfirm();
  const { t, language } = useI18n();
  const surfaceHelpId = useId();
  const [surface, setSurface] = useState("");
  const initialStatus = initial?.tooth_status ?? (initial ? "observation" : "not_examined");
  const [saved, setSaved] = useState(() => ({
    status: initialStatus, diagnosis: initial?.diagnosis ?? "", observation: initial?.observation ?? "",
    revision: revisions.get("") ?? 0,
  }));
  const [toothStatus, setToothStatus] = useState<ToothStatus | undefined>(compact ? initialStatus : undefined);
  const [diagnosis, setDiagnosis] = useState(compact ? initial?.diagnosis ?? "" : "");
  const [options, setOptions] = useState<ToothSurfaceOptions | null>(null);
  const [optionsError, setOptionsError] = useState<unknown>(null);
  const [optionsAttempt, setOptionsAttempt] = useState(0);
  const [loadedContext, setFresh] = useState<AppointmentClinicalContext | null>(null);
  const fresh = compact ? context : loadedContext;
  const [observation, setObservation] = useState(compact ? initial?.observation ?? "" : "");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState(false);
  const [conflict, setConflict] = useState(false);
  const saving = useRef(false);
  const dirtyNow = useRef(false);
  const controller = useRef(new AbortController());
  const request = useRef<{ fingerprint: string; key: string } | null>(null);
  const dirty = compact ? observation !== saved.observation || diagnosis !== saved.diagnosis || toothStatus !== saved.status || Boolean(reason)
    : Boolean(observation || reason || toothStatus || diagnosis);
  dirtyNow.current = dirty;
  useEffect(() => { onDirtyChange?.(dirty || pending); return () => onDirtyChange?.(false); }, [dirty, pending, onDirtyChange]);
  const validContent = Boolean(observation.trim() || diagnosis.trim() || (!surface && toothStatus && toothStatus !== "observation"));
  useUnsavedEntryWarning(dirty);
  useEffect(() => {
    if (compact) return;
    const active = new AbortController();
    setOptions(null); setOptionsError(null);
    medicalToothApi.surfaceOptions({ business_id: context.business_id, patient_id: context.patient.id,
      appointment_id: context.appointment.id, tooth }, active.signal)
      .then(value => { if (!active.signal.aborted) setOptions(value); })
      .catch(cause => { if (!active.signal.aborted) {
        if (axios.isAxiosError(cause) && [401, 403].includes(cause.response?.status ?? 0)) onDenied(cause);
        else setOptionsError(cause);
      } });
    return () => active.abort();
  }, [context.business_id, context.patient.id, context.appointment.id, tooth, optionsAttempt, onDenied, compact]);
  useEffect(() => {
    const active = new AbortController(); controller.current = active;
    if (compact) return () => active.abort();
    setFresh(null); setError(null);
    medicalClinicalApi.appointmentContext({ business_id: context.business_id, appointment_id: context.appointment.id }, active.signal)
      .then(value => { if (!active.signal.aborted) {
        if (value.patient.id !== context.patient.id) onDenied(new Error("The appointment patient changed. Reload the medical workspace."));
        else setFresh(value);
      } })
      .catch(cause => { if (!active.signal.aborted) {
        if (axios.isAxiosError(cause) && [401, 403].includes(cause.response?.status ?? 0)) onDenied(cause);
        else setError(cause);
      } });
    return () => active.abort();
  }, [context.business_id, context.patient.id, context.appointment.id, attempt, onDenied, compact]);
  useImperativeHandle(control, () => ({ save, isPending: () => saving.current, isDirty: () => dirtyNow.current }));
  async function save(): Promise<boolean> {
    if (saving.current || conflict || !fresh?.actions.save_draft || !fresh.encounter) return false;
    if (!dirtyNow.current) return true;
    if (!validContent) return false;
    if (surface && (!options?.reference || !options.surfaces.some(item => item.code === surface))) return false;
    saving.current = true; setPending(true); setError(null);
    const signal = controller.current.signal;
    try {
      const current = compact ? await medicalClinicalApi.appointmentContext({
        business_id: fresh.business_id, appointment_id: fresh.appointment.id,
      }, signal) : fresh;
      if (signal.aborted) return false;
      if (current.patient.id !== fresh.patient.id || current.encounter?.id !== fresh.encounter.id || !current.actions.save_draft) {
        setConflict(true);
        setError(new Error("The clinical context changed."));
        return false;
      }
      const payload = { business_id: current.business_id, patient_id: current.patient.id, encounter_id: current.encounter.id,
        tooth, expected_patient_revision: current.patient.revision, expected_encounter_revision: current.encounter.revision,
        expected_tooth_revision: compact ? saved.revision : (revisions.get(surface) ?? 0), observation, reason,
        ...(compact || diagnosis ? { diagnosis } : {}),
        ...(!surface && toothStatus ? { tooth_status: toothStatus } : {}),
        ...(surface ? { surface, surface_reference: options!.reference! } : {}) };
      const fingerprint = JSON.stringify(payload);
      if (request.current?.fingerprint !== fingerprint) request.current = { fingerprint, key: crypto.randomUUID() };
      const result = await medicalToothApi.save(payload, request.current.key, signal);
      if (!signal.aborted) {
        if (compact) setSaved({ status: toothStatus ?? saved.status, observation, diagnosis, revision: result.revision });
        dirtyNow.current = false;
        onSaved();
        return true;
      }
    } catch (cause) {
      if (!signal.aborted) {
        const status = axios.isAxiosError(cause) ? cause.response?.status : undefined;
        if (status === 401 || status === 403) onDenied(cause);
        else { setError(cause); if (status === 409) setConflict(true); }
      }
    } finally { saving.current = false; if (!signal.aborted) setPending(false); }
    return false;
  }
  if (!fresh) return error ? <ErrorState message={getApiErrorMessage(error)} action={<Button size="lg" variant="secondary" onClick={() => setAttempt(x => x + 1)}>{t("common.retry")}</Button>} /> : <LoadingState />;
  if (!fresh.actions.save_draft || !fresh.encounter) return <p className="text-sm text-platforma-subtle">{t("medical.tooth.readOnly")}</p>;
  return <form autoComplete="off" className={compact ? "appointment-inline-tooth-editor" : "space-y-4 border-t border-platforma-border pt-4"} data-testid="tooth-editor" onSubmit={event => { event.preventDefault(); void save(); }}>
    {!compact && <h3 className="font-medium">{t("medical.tooth.new")}</h3>}
    {!compact && <Select label={t("medical.tooth.surface")} value={surface} aria-describedby={dirty ? surfaceHelpId : undefined}
      disabled={!options || dirty || pending || conflict}
      options={[{ value: "", label: t("medical.tooth.whole") }, ...(options?.surfaces ?? []).map(item => ({ value: item.code, label: item.labels[language] || item.code }))]}
      onChange={event => { if (!dirtyNow.current && !saving.current && !conflict) setSurface(event.target.value); }} />}
    {!compact && dirty ? <p id={surfaceHelpId} className="text-sm text-platforma-subtle">{t("medical.tooth.surfaceLocked")}</p> : null}
    {!compact && (optionsError ? <ErrorState message={getApiErrorMessage(optionsError)} action={<Button type="button" size="lg" variant="secondary" onClick={() => setOptionsAttempt(x => x + 1)}>{t("common.retry")}</Button>} /> : !options ? <LoadingState /> : null)}
    {!surface && <div>
      <p className="mb-1 text-sm font-semibold">{t("medical.tooth.status")}</p>
      <ActionMenu key={statusMenu?.sequence} initialAnchor={statusMenu?.anchor}
        label={t("medical.tooth.changeStatus")} disabled={pending || conflict}
        overlay={compact ? undefined : "modal"} triggerClassName="w-full justify-between"
        triggerContent={<><span>{t(toothStatus ? `medical.tooth.status.${toothStatus}` : "medical.tooth.changeStatus")}</span><ChevronDown aria-hidden="true" size={16} /></>}
        items={toothStatuses.filter(value => value !== "not_examined" && value !== "no_findings"
          && (value !== "treated" || saved.status === "caries" || saved.status === "treated"))
          .map(value => ({ key: value, label: t(`medical.tooth.status.${value}`),
            icon: toothStatus === value ? Check : CircleDot, onSelect: () => setToothStatus(value) }))} />
    </div>}
    <Textarea rows={1} className="tooth-editor-autogrow" label={t("medical.tooth.diagnosis")} value={diagnosis}
      maxLength={2000} disabled={pending} readOnly={conflict} onChange={event => setDiagnosis(event.target.value)} />
    <Textarea rows={1} className="tooth-editor-autogrow" label={t("medical.tooth.observation")} aria-label={t("medical.tooth.observation")} value={observation} maxLength={32768} required={!diagnosis.trim() && (Boolean(surface) || !toothStatus || toothStatus === "observation")} disabled={pending} readOnly={conflict}
      onChange={event => { dirtyNow.current = Boolean(event.target.value || reason || toothStatus); setObservation(event.target.value); }} />
    {!compact && <Textarea label={t("medical.tooth.reason")} aria-label={t("medical.tooth.reason")} value={reason} maxLength={2000} disabled={pending} readOnly={conflict}
      onChange={event => { dirtyNow.current = Boolean(observation || event.target.value || toothStatus); setReason(event.target.value); }} />}
    {error ? <ErrorState message={conflict ? t("medical.clinical.conflict") : getApiErrorMessage(error)} /> : null}
    {compact && saved.status === "caries" && toothStatus === "caries" &&
      <Button type="button" variant="secondary" disabled={dirty || pending || conflict} onClick={() => {
        setToothStatus("treated"); setDiagnosis(""); setObservation("");
      }}>{t("medical.tooth.markCariesTreated")}</Button>}
    {compact && saved.status === "caries" && toothStatus === "treated" &&
      <p role="status" className="text-sm text-platforma-subtle">{t("medical.tooth.treatedPending")}</p>}
    {conflict ? <Button type="button" size="lg" variant="secondary" onClick={async () => { if (!dirtyNow.current || (await confirmCrm(t("medical.clinical.discard")))) onReload(); }}>{t("medical.clinical.reload")}</Button> : null}
    <Button type="submit" size={compact ? "md" : "lg"} isLoading={pending} disabled={!dirty || !validContent || conflict}>{t(compact ? "common.save" : "medical.tooth.save")}</Button>
  </form>;
}
