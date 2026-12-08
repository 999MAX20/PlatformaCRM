import { useCrmConfirm } from "../../components/actions/useCrmConfirm";
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { useQueryClient } from "@tanstack/react-query";
import axios from "axios";
import { medicalReceptionApi, receptionPrimaryQueryKey, type FollowUpOption, type FollowUpPlanStep, type FollowUpScope, type ReceptionResult } from "../../api/medicalReception";
import { getApiErrorMessage } from "../../api/client";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Select } from "../../components/ui/Select";
import { ErrorState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import { useUnsavedEntryWarning } from "../auth/useUnsavedEntryWarning";
import { FollowUpOptionPicker } from "./FollowUpOptionPicker";

export function ClinicalFollowUp({ scope, revision, planSteps, initialPeriod, onSaved, onDenied, onReload, onClose, closeControl }: {
  scope: FollowUpScope; revision: number; onDenied: (cause: unknown) => void; onReload: () => void;
  onClose: () => void; closeControl?: Ref<{ close: () => void }>; planSteps?: FollowUpPlanStep[];
  initialPeriod?: { from: string; until: string }; onSaved?: (result: ReceptionResult) => void;
}) {
  const confirmCrm = useCrmConfirm();
  const queryClient = useQueryClient();
  const { t } = useI18n();
  const [service, setService] = useState<FollowUpOption | null>(null);
  const [staff, setStaff] = useState<FollowUpOption | null>(null);
  const [from, setFrom] = useState(initialPeriod?.from ?? "");
  const [until, setUntil] = useState(initialPeriod?.until ?? "");
  const [duration, setDuration] = useState("");
  const [planStepId, setPlanStepId] = useState("");
  const [onsite, setOnsite] = useState(false);
  const [pending, setPending] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [conflict, setConflict] = useState(false);
  const [result, setResult] = useState<ReceptionResult | null>(null);
  const request = useRef<{ fingerprint: string; key: string } | null>(null);
  const inFlight = useRef(false);
  const controller = useRef(new AbortController());
  const title = useRef<HTMLHeadingElement>(null);
  useUnsavedEntryWarning(dirty);
  useEffect(() => {
    const active = new AbortController(); controller.current = active; title.current?.focus();
    return () => active.abort();
  }, []);
  async function close() {
    if (!inFlight.current && (!dirty || (await confirmCrm(t("medical.clinical.discard"))))) onClose();
  }
  useImperativeHandle(closeControl, () => ({ close }));
  async function submit() {
    if (inFlight.current || conflict || !service || !staff) return;
    const payload = { ...scope, expected_revision: revision, service_id: service.id,
      preferred_resource_id: staff.id, recommended_from: from, recommended_until: until,
      duration_minutes: duration ? Number(duration) : null, patient_in_clinic: onsite,
      ...(planStepId ? { source_plan_step_id: planStepId } : {}) };
    const fingerprint = JSON.stringify(payload);
    if (request.current?.fingerprint !== fingerprint) request.current = { fingerprint, key: crypto.randomUUID() };
    inFlight.current = true; setPending(true); setError(null);
    const signal = controller.current.signal;
    try {
      const saved = await medicalReceptionApi.create(payload, request.current.key, signal);
      if (!signal.aborted) {
        setResult(saved); setDirty(false); onSaved?.(saved);
        void queryClient.invalidateQueries({ queryKey: receptionPrimaryQueryKey(scope) });
      }
    } catch (cause) {
      if (!signal.aborted) {
        const status = axios.isAxiosError(cause) ? cause.response?.status : undefined;
        if (status === 401 || status === 403 || status === 404) onDenied(cause);
        else { setError(cause); if (status === 409) setConflict(true); }
      }
    } finally { inFlight.current = false; if (!signal.aborted) setPending(false); }
  }
  return <section className="space-y-4" data-testid="clinical-follow-up">
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-platforma-border pb-3">
      {!closeControl && <h2 ref={title} tabIndex={-1} className="text-base font-semibold">{t("medical.reception.request")}</h2>}
      <Button type="button" size="lg" variant="secondary" disabled={pending} onClick={close}>{t("common.back")}</Button>
    </div>
    {result ? <div className="space-y-2" role="status">
      <p>{t("medical.reception.sent")}</p>
      <p className="text-sm text-platforma-subtle">{t(`medical.reception.state.${result.state}`)}</p>
    </div> : <form autoComplete="off" className="space-y-4" onChange={() => setDirty(true)} onSubmit={event => { event.preventDefault(); void submit(); }}>
      <p className="text-sm text-platforma-subtle">{t("medical.reception.notBooking")}</p>
      {!!planSteps?.length && <Select label={t("medical.reception.planStep")} value={planStepId} disabled={pending || conflict}
        options={[{ value: "", label: t("medical.reception.withoutPlanStep") }, ...planSteps.map(step => ({ value: step.id, label: step.label }))]}
        onChange={event => { setPlanStepId(event.target.value); setDirty(true); }} />}
      <div className="grid min-w-0 gap-4 md:grid-cols-2">
        <FollowUpOptionPicker scope={scope} kind="service" value={service} onChange={(value, changed) => { setService(value); if (changed) setDirty(true); }} onDenied={onDenied} disabled={pending || conflict} />
        <FollowUpOptionPicker scope={scope} kind="staff" value={staff} onChange={(value, changed) => { setStaff(value); if (changed) setDirty(true); }} onDenied={onDenied} disabled={pending || conflict} />
        <Input type="date" label={t("medical.reception.from")} value={from} required disabled={pending || conflict}
          onChange={event => { setFrom(event.target.value); if (!until || until < event.target.value) setUntil(event.target.value); }} />
        <Input type="date" label={t("medical.reception.until")} value={until} min={from || undefined} required disabled={pending || conflict}
          onChange={event => setUntil(event.target.value)} />
        <Input type="number" label={t("medical.reception.duration")} value={duration} min={1} step={1} disabled={pending || conflict}
          onChange={event => setDuration(event.target.value)} />
        <label className="flex min-h-11 items-center gap-3 text-sm">
          <input type="checkbox" className="h-5 w-5 accent-platforma-primary" checked={onsite} disabled={pending || conflict}
            onChange={event => setOnsite(event.target.checked)} />{t("medical.reception.onsite")}
        </label>
      </div>
      {error ? <ErrorState message={conflict ? t("medical.clinical.conflict") : getApiErrorMessage(error)} /> : null}
      {conflict ? <Button type="button" size="lg" variant="secondary" onClick={async () => {
        if (!dirty || (await confirmCrm(t("medical.clinical.discard")))) onReload();
      }}>{t("medical.clinical.reload")}</Button> : <Button type="submit" size="lg" isLoading={pending}
        disabled={!service || !staff || !from || !until}>{t("medical.reception.send")}</Button>}
    </form>}
  </section>;
}
