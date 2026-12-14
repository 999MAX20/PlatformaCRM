import { useCallback, useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { medicalSigningApi as api, type SigningState } from "../../../api/medicalSigning";
import type { DocumentReadScope } from "../../../api/medicalDocuments";
import { getApiErrorMessage } from "../../../api/client";
import { Button } from "../../../components/ui/Button";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { useI18n } from "../../../lib/i18n";
import { MedicalRoleCommand, type RoleFormControl } from "../roles/MedicalRoleCommand";
import { medicalRoleDenied } from "../roles/useMedicalRolePage";
import { SigningPdf } from "./SigningPdf";
import { EgovMobileSigning } from "./EgovMobileSigning";
import { PatientSignatureStatus, waitingForSignature } from "./PatientSignatureStatus";
import { formatDateTime } from "../../../lib/format";
import { localeByLanguage } from "../../calendar/calendarConstants";
import { useAuth } from "../../auth/AuthProvider";

export function SignedDocumentReader({ scope, versionId, onDenied }: {
  scope: DocumentReadScope; versionId: number; onDenied: (cause: unknown) => void;
}) {
  const { t, language } = useI18n();
  const { user } = useAuth();
  const signing = useQuery({
    queryKey: ["signed-document-reader", user?.id, scope, versionId, language], gcTime: 0, retry: false,
    queryFn: ({ signal }) => api.read(scope, versionId, language, signal),
  });
  if (signing.isPending) return <LoadingState />;
  if (signing.error) return <ErrorState error={signing.error} inFlow onReadRetry={() => signing.refetch()} />;
  const finalization = signing.data?.finalization;
  if (!finalization) return <ErrorState message={t("medical.documents.nativePdfUnavailable")} inFlow onReadRetry={() => signing.refetch()} />;
  return <section className="min-w-0 space-y-3" data-testid="document-signing">
    <p className="break-words text-sm text-platforma-subtle" data-testid="document-finalization">
      {finalization.actor.name} · {formatDateTime(finalization.created_at, undefined, true, localeByLanguage[language])}
    </p>
    <PatientSignatureStatus signature={signing.data?.patient_signature} showTime />
    <SigningPdf key={finalization.artifact_id} scope={scope} versionId={versionId} artifactId={finalization.artifact_id}
      canExport={!!signing.data?.can_export_finalized} onDenied={onDenied} autoPreview />
  </section>;
}

export function DocumentSigning({ scope, versionId, control, onSignature }: {
  onSignature?: (versionId: number, status: SigningState["patient_signature"]) => void;
  scope: DocumentReadScope; versionId: number; control: RoleFormControl;
}) {
  const { t, language } = useI18n();
  const [value, setValue] = useState<SigningState | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const [checkedPhone, setCheckedPhone] = useState(false);
  const [invite, setInvite] = useState<{ sessionId: string; token: string; message: string } | null>(null);
  const [sentSession, setSentSession] = useState<string | null>(null);
  const [egovInvite, setEgovInvite] = useState<{ id: string; link: string } | null>(null);
  const reload = useCallback(() => { setValue(null); setAttempt(n => n + 1); }, []);
  useEffect(() => {
    const controller = new AbortController(); setValue(null); setError(null);
    api.read(scope, versionId, language, controller.signal).then(result => {
      if (!controller.signal.aborted) setValue(result);
    }).catch(cause => {
      if (!controller.signal.aborted) {
        if (medicalRoleDenied(cause)) control.onDenied(cause); else setError(cause);
      }
    });
    return () => controller.abort();
  }, [scope, versionId, language, attempt, control.onDenied]);
  useEffect(() => {
    if (value) onSignature?.(versionId, value.patient_signature);
  }, [onSignature, value, versionId]);
  const mobileAttempt = value?.egov?.current;
  const activeEgov = mobileAttempt && ["invited", "starting", "pending", "cancelling"].includes(mobileAttempt.state);
  const awaiting = (!!activeEgov && !mobileAttempt?.locked) || !!(value && waitingForSignature(value));
  useEffect(() => {
    if (!awaiting) return;
    const controller = new AbortController();
    let pending = false;
    const refresh = async () => {
      if (pending || document.hidden || control.guard.current.pending) return;
      pending = true;
      try {
        const next = await api.read(scope, versionId, language, controller.signal);
        if (!controller.signal.aborted && !control.guard.current.pending) setValue(next);
      } catch (cause) {
        if (!controller.signal.aborted && medicalRoleDenied(cause)) control.onDenied(cause);
      } finally { pending = false; }
    };
    const timer = window.setInterval(refresh, 5000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [awaiting, scope, versionId, language, attempt, control.guard, control.onDenied]);
  const commandControl = { ...control, onSaved: reload };
  const smsSession = value?.current?.state === "pending" && value.next_signer === "patient_or_representative";
  const smsInvite = smsSession && invite && invite.sessionId === value?.current?.id ? invite : null;
  const smsSignature = value?.patient_signature?.method === "sms" ? value.patient_signature : null;
  const canOfferSms = value?.sms && (value.can_start || (smsSession && value.can_invite_patient));
  const mobilePreview = mobileAttempt && (activeEgov || mobileAttempt.state === "signed")
    ? mobileAttempt.artifact_id : undefined;
  const previewId = value?.finalization?.artifact_id ?? mobilePreview ??
    (value?.synthetic_enabled ? value.current?.artifact_id : undefined) ??
    ((value?.synthetic_enabled || value?.egov) && value.artifact?.scan_status === "clean" ? value.artifact.id : undefined);
  return <section className="min-w-0 space-y-3" data-testid="document-signing">
    <h4 className="text-sm font-medium">{t("medical.signing.title")}</h4>
    {error ? <ErrorState message={getApiErrorMessage(error)} action={<Button type="button" size="lg" onClick={reload}>{t("common.retry")}</Button>} /> : !value ? <LoadingState /> : <>
      <p className="text-sm text-platforma-subtle">
        {t(value.egov || value.sms ? "medical.signature.local" : value.synthetic_enabled ? "medical.signing.synthetic" : "medical.signing.unavailable")}
      </p>
      {value.current && !value.egov && !smsSignature ? <p role="status" className="text-sm font-medium">{t(`medical.signing.${value.current.state}`)}</p> : null}
      <PatientSignatureStatus signature={value.egov?.current ? null : value.patient_signature} showTime />
      {value.finalization ? <div className="space-y-1 text-sm" data-testid="document-finalization">
        <p className="font-medium">{t("medical.signing.finalized")}</p>
        <p className="break-words text-platforma-subtle">{value.finalization.actor.name} · {formatDateTime(value.finalization.created_at, undefined, true, localeByLanguage[language])}</p>
      </div> : null}
      {value.next_signer ? <p className="text-sm">{t("medical.signing.next")}: {t(`medical.rules.role.${value.next_signer}`)}</p> : null}
      {!value.prerequisites.ready && !value.finalization ? <p className="text-sm">{t("medical.signing.reviewRequired")}</p> : null}
      {previewId ? <SigningPdf key={previewId} scope={scope} versionId={versionId} artifactId={previewId}
        canExport={value.can_export_finalized} onDenied={control.onDenied} /> : null}
      {value.can_prepare && !value.artifact ? <MedicalRoleCommand payload={{ ...scope, language }} dirty={false} control={commandControl}
        label={t("medical.signing.prepare")} submit={data => api.prepare(versionId, data)}>{null}</MedicalRoleCommand> : null}
      {value.artifact && value.artifact.scan_status !== "clean" ? <p role="status" className="text-sm">{t("medical.signing.quarantine")}</p> : null}
      {value.egov && canOfferSms ? <h5 className="text-sm font-semibold">{t("medical.signature.choose")}</h5> : null}
      <div className={value.egov && canOfferSms ? "grid gap-3 md:grid-cols-2" : "space-y-3 empty:hidden"}>
      {value.egov ? <EgovMobileSigning key={value.egov.current?.id ?? "new"} state={value.egov} scope={scope} versionId={versionId} control={commandControl}
        cleanArtifactId={value.artifact?.scan_status === "clean" ? value.artifact.id : undefined}
        invite={egovInvite} onInvite={setEgovInvite} /> : null}
      {canOfferSms ? <section className="min-w-0 space-y-3 rounded-xl border border-platforma-border p-3 sm:p-4" data-testid="sms-signing">
        <h5 className="text-sm font-semibold">{t("medical.sms.methodSms")}</h5>
        {value.sms === "ready" ? <p className="text-sm text-platforma-subtle md:min-h-10">{t("medical.sms.approvalHint")}</p> : null}
        {value.sms !== "ready" ? <p className="text-sm text-platforma-subtle">{t(`medical.sms.need.${value.sms}`)}</p> : null}
        {value.can_start && value.artifact && value.sms === "ready" ? <MedicalRoleCommand
          payload={{ ...scope, artifact_id: value.artifact.id }} dirty={false} control={commandControl}
          label={t("medical.sms.start")} submit={(data, key) => api.start(versionId, data, key)}>{null}</MedicalRoleCommand> : null}
      </section> : null}
      </div>
      {!value.egov && !value.sms && value.can_start && value.artifact ? <MedicalRoleCommand payload={{ ...scope, artifact_id: value.artifact.id }} dirty={false} control={commandControl}
        label={t("medical.signing.start")} submit={(data, key) => api.start(versionId, data, key)}>{null}</MedicalRoleCommand> : null}
      {value.can_invite_patient && value.current && value.sms === "ready" ? <MedicalRoleCommand
        payload={checkedPhone ? { business_id: scope.business_id, patient_id: scope.patient_id,
          appointment_id: "appointment_id" in scope ? scope.appointment_id : undefined,
          participation_id: "participation_id" in scope ? scope.participation_id : undefined, session_id: value.current.id,
          expected_revision: value.current.revision, personally_verified: true } : null}
        dirty={checkedPhone} control={commandControl} label={t("medical.sms.invite")}
        submit={async data => {
          const result = await api.invitePatient(versionId, data);
          setInvite({ sessionId: data.session_id, ...result });
          setCheckedPhone(false);
        }}>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={checkedPhone} onChange={event => setCheckedPhone(event.target.checked)} />
          {t("medical.sms.phoneChecked")}
        </label>
      </MedicalRoleCommand> : null}
      {smsSession && smsSignature && !value.can_invite_patient && (!smsInvite || !awaiting)
        ? <p className="text-sm text-platforma-subtle">{t("medical.sms.replace")}</p> : null}
      {smsInvite && awaiting ? <div className="space-y-3 rounded-xl border border-platforma-border p-4">
        <p className="text-sm font-semibold">{t("medical.sms.messagePreview")}</p>
        <p className="break-all text-sm text-platforma-subtle" data-testid="patient-sms-message">{smsInvite.message}</p>
        {sentSession === smsInvite.sessionId ? <p role="status" className="text-sm">{t("medical.sms.linkAccepted")}</p>
          : <MedicalRoleCommand payload={{ token: smsInvite.token }} dirty={false} control={commandControl} label={t("medical.sms.sendLink")}
            submit={async ({ token }) => {
              await api.sendPatientLink(versionId, token);
              setSentSession(smsInvite.sessionId);
            }}>{null}</MedicalRoleCommand>}
        <a className="inline-flex min-h-11 items-center font-medium text-platforma-primary underline"
          href={`/medical-signing#${smsInvite.token}`} target="_blank" rel="noopener noreferrer">{t("medical.sms.patientLink")}</a>
      </div> : null}
      {value.current && value.can_sign ? <MedicalRoleCommand payload={{
        ...scope, session_id: value.current.id, expected_revision: value.current.revision, action: "sign" as const,
      }} dirty={false} control={commandControl}
        label={t("medical.signing.sign")} submit={(data, key) => api.advance(versionId, data, key)}>{null}</MedicalRoleCommand> : null}
      {value.current && value.can_cancel ? <MedicalRoleCommand payload={{ ...scope, session_id: value.current.id, expected_revision: value.current.revision, action: "cancel" as const }}
        dirty={false} control={commandControl} label={t("medical.signing.cancel")} submit={(data, key) => api.advance(versionId, data, key)}>{null}</MedicalRoleCommand> : null}
      {value.can_finalize && value.finalize_artifact_id ? <MedicalRoleCommand
        payload={{ ...scope, artifact_id: value.finalize_artifact_id, expected_state_revision: value.state_revision }} dirty={false}
        control={{ ...control, onSaved: () => { reload(); control.onSaved(); } }} label={t("medical.signing.finalize")}
        submit={(data, key) => api.finalize(versionId, data, key)}>{null}</MedicalRoleCommand> : null}
      <Button type="button" size="lg" variant="secondary" onClick={reload}>{t("medical.signing.refresh")}</Button>
    </>}
  </section>;
}
