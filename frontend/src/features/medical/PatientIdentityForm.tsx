import { PatientProfile, type ProfileActions } from "../dentalWorkspace/PatientProfile";
import { useEffect, useId, useRef, useState } from "react";
import { useLocation } from "react-router";
import axios from "axios";
import { medicalPatientsApi, type PatientAdministration, type PatientDemographics, type PatientScope, type PatientVerificationForm } from "../../api/medicalPatients";
import { getApiErrorMessage } from "../../api/client";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Select } from "../../components/ui/Select";
import { Textarea } from "../../components/ui/Textarea";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";

const surveySections = [
  { label: "patientBasics", fields: [["last_name", 100], ["first_name", 100], ["middle_name", 100], ["nationality", 120]] },
  { label: "patientResidence", fields: [["settlement_type", 16], ["region", 120], ["district", 120], ["locality", 120], ["street", 160], ["house", 32], ["apartment", 32]] },
  { label: "patientWork", fields: [["workplace", 255], ["position", 120], ["education", 120]] },
  { label: "patientInsurance", fields: [["insurer", 255], ["policy_number", 80]] },
] as const;

export type PatientEditMode = "create" | "preliminary" | "verify" | "correct" | "correctIin";

export function PatientIdentityForm({ profile, mode, patient, clientId, clientName, scope, onSaved, onDenied, onCancel, onDraft, inline = false, readOnly = false, sectionNavigation = false }: {
  mode: PatientEditMode; patient: PatientAdministration | null; clientId: number; clientName: string; scope: PatientScope;
  onSaved: () => void; onDenied: () => void; onCancel: () => void;
  inline?: boolean; readOnly?: boolean;
  sectionNavigation?: boolean;
  profile?: ProfileActions;
  onDraft?: (state: { dirty: boolean; pending: boolean }) => void;
}) {
  const { t, language } = useI18n();
  const { hash } = useLocation();
  const correction = mode === "correct" || mode === "correctIin";
  const fieldId = (field: string) => inline || correction ? `${correction ? "correct" : "patient"}-field-${field}` : undefined;
  useEffect(() => {
    if (!inline && !correction || !/^#patient-field-[a-z_]+$/.test(hash)) return;
    const id = correction ? hash.slice(1).replace("patient-", "correct-") : hash.slice(1);
    const frame = requestAnimationFrame(() => {
      const field = document.getElementById(id);
      field?.focus({ preventScroll: true });
      field?.scrollIntoView({ block: "center" });
    });
    return () => cancelAnimationFrame(frame);
  }, [hash, inline, correction]);
  const sectionPrefix = useId();
  const sectionId = (label: string) => `${sectionPrefix}-${label}`;
  const [activeSection, setActiveSection] = useState<string>(surveySections[0].label);
  const [survey, setSurvey] = useState<PatientDemographics>(patient?.demographics ?? {});
  const [name, setName] = useState(patient?.full_name ?? "");
  const [birth, setBirth] = useState(patient?.demographics.date_of_birth ?? "");
  const [sex, setSex] = useState(patient?.demographics.sex ?? "");
  const [address, setAddress] = useState(patient?.demographics.address ?? "");
  const [iin, setIin] = useState(patient?.iin ?? "");
  const [reason, setReason] = useState("");
  const [protocol, setProtocol] = useState<PatientVerificationForm | null>(null);
  const [method, setMethod] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});
  const [protocolError, setProtocolError] = useState<unknown>(null);
  const [error, setError] = useState<unknown>(null);
  const [conflict, setConflict] = useState(false);
  const [pending, setPending] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const request = useRef<AbortController | null>(null);
  const lastCommand = useRef<{ payload: string; key: string } | null>(null);
  const needsProtocol = mode === "verify" || mode === "correct" || mode === "correctIin";
  const dirty = iin !== (patient?.iin ?? "") || !!reason || Object.values(fields).some(Boolean) ||
    name !== (patient?.full_name ?? "") || birth !== (patient?.demographics.date_of_birth ?? "") ||
    sex !== (patient?.demographics.sex ?? "") || address !== (patient?.demographics.address ?? "") ||
    JSON.stringify(survey) !== JSON.stringify(patient?.demographics ?? {});
  useEffect(() => { onDraft?.({ dirty, pending }); }, [dirty, pending, onDraft]);
  const selectedMethod = protocol?.methods.find(item => item.code === method);

  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (!needsProtocol) return;
    const controller = new AbortController();
    setProtocolError(null);
    medicalPatientsApi.verificationForm(scope, controller.signal).then(data => {
      setProtocol(data);
      setMethod(data.methods[0]?.code ?? "");
    }).catch(cause => {
      if (controller.signal.aborted) return;
      if (axios.isAxiosError(cause) && [401, 403].includes(cause.response?.status ?? 0)) onDenied();
      else setProtocolError(cause);
    });
    return () => controller.abort();
  }, [scope.business_id, scope.branch_id, needsProtocol, attempt]);

  async function submit() {
    if (request.current || conflict || readOnly) return;
    const demographics = { ...survey, date_of_birth: birth, sex, address };
    const payload = mode === "create" ? { ...scope, client_id: clientId, demographics, iin: iin || null }
      : mode === "preliminary" ? { ...scope, expected_revision: patient!.revision, demographics, iin: iin || null, reason }
      : { ...scope, expected_revision: patient!.revision, expected_client_updated_at: patient!.client_updated_at,
        protocol_reference: protocol!.reference, method, fields,
        ...(mode === "correct" ? { full_name: name, demographics, reason } : mode === "correctIin" ? { iin: iin || null, reason } : {}) };
    const fingerprint = JSON.stringify(payload);
    if (lastCommand.current?.payload !== fingerprint) lastCommand.current = { payload: fingerprint, key: crypto.randomUUID() };
    const key = lastCommand.current.key;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError(null);
    try {
      if (mode === "create") await medicalPatientsApi.create(payload as Parameters<typeof medicalPatientsApi.create>[0], key, controller.signal);
      else if (mode === "preliminary") await medicalPatientsApi.preliminary(patient!.id, payload as Parameters<typeof medicalPatientsApi.preliminary>[1], key, controller.signal);
      else if (mode === "verify") await medicalPatientsApi.verify(patient!.id, payload as Parameters<typeof medicalPatientsApi.verify>[1], key, controller.signal);
      else if (mode === "correctIin") await medicalPatientsApi.correctIin(patient!.id, payload as Parameters<typeof medicalPatientsApi.correctIin>[1], key, controller.signal);
      else await medicalPatientsApi.correct(patient!.id, payload as Parameters<typeof medicalPatientsApi.correct>[1], key, controller.signal);
      if (!controller.signal.aborted) onSaved();
    } catch (cause) {
      if (controller.signal.aborted) return;
      const status = axios.isAxiosError(cause) ? cause.response?.status : undefined;
      if (status === 401 || status === 403) onDenied();
      else { setConflict(status === 409); setError(cause); }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  const [birthYear, birthMonth, birthDay] = birth.split("-").map(Number);
  const today = new Date();
  const beforeBirthday = today.getMonth() + 1 < birthMonth ||
    (today.getMonth() + 1 === birthMonth && today.getDate() < birthDay);
  const age = birth ? Math.max(0, today.getFullYear() - birthYear - Number(beforeBirthday)) : null;
  const surveyFields = (fields: ReadonlyArray<readonly [keyof PatientDemographics, number]>) => fields.map(([key, maxLength]) =>
    <Input id={fieldId(key)} key={key} label={t(`medical.${key}`)} maxLength={maxLength} readOnly={readOnly} value={survey[key] ?? ""}
      onChange={event => setSurvey(current => ({ ...current, [key]: event.target.value }))} />);
  const addressField = <Textarea id={fieldId("address")} label={t("medical.address")} value={address} onChange={event => setAddress(event.target.value)} maxLength={2000} className="text-base sm:text-sm" />;
  if (profile && inline && !needsProtocol) return <PatientProfile {...profile}
    {...{ clientName, patient, iin, reason, pending, dirty, conflict, error, submit }}
    sections={surveySections} data={{ ...survey, date_of_birth: birth, sex, address }}
    changeIin={setIin} changeReason={setReason}
    change={(key, value) => {
      if (key === "date_of_birth") setBirth(value);
      else if (key === "address") setAddress(value);
      else if (key === "sex") setSex(value);
      else setSurvey(current => ({ ...current, [key]: value }));
    }}
    reset={() => {
      if (request.current) return;
      setSurvey(patient?.demographics ?? {});
      setBirth(patient?.demographics.date_of_birth ?? ""); setSex(patient?.demographics.sex ?? "");
      setAddress(patient?.demographics.address ?? ""); setIin(patient?.iin ?? ""); setReason(""); setError(null);
      if (conflict) onCancel();
    }} />
  return <form className="space-y-4" autoComplete="off" onSubmit={event => { event.preventDefault(); void submit(); }}>
    {sectionNavigation && <nav className="patient-data-sections" aria-label={t("medical.title")}>
      {surveySections.map(({ label }) => <a key={label} href={`#${sectionId(label)}`}
        aria-current={activeSection === label ? "location" : undefined} className="platforma-focus-ring" onClick={event => {
          event.preventDefault();
          const heading = document.getElementById(sectionId(label));
          heading?.focus({ preventScroll: true });
          heading?.scrollIntoView({ block: "start" });
          setActiveSection(label);
        }}>{t(`medical.${label}`)}</a>)}
    </nav>}
    {!inline && <p className="break-words text-sm font-semibold text-platforma-text">{patient?.full_name ?? clientName}</p>}
    {mode === "verify" && patient ? <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
      {[["birth", patient.demographics.date_of_birth], ["sex", patient.demographics.sex], ["address", patient.demographics.address], ["iin", patient.iin]].map(([label, value]) =>
        <div key={label} className="min-w-0"><dt className="text-platforma-subtle">{t(`medical.${label}`)}</dt><dd className="mt-1 whitespace-pre-wrap break-words text-platforma-text">{value || "—"}</dd></div>)}
    </dl> : null}
    <fieldset disabled={pending || conflict || readOnly} className="min-w-0 space-y-4">
      {mode === "correct" ? <Input id={fieldId("full_name")} label={t("medical.fullName")} value={name} onChange={event => setName(event.target.value)} required maxLength={255} className="min-h-11 text-base sm:text-sm" /> : null}
      {mode !== "verify" && mode !== "correctIin" ? <>
        {inline && <><h3 id={sectionId("patientBasics")} tabIndex={-1} className="font-semibold patient-data-anchor">{t("medical.patientBasics")}</h3>
          {mode !== "correct" && <Input id={fieldId("full_name")} label={t("medical.fullName")} value={patient?.full_name ?? clientName} readOnly />}
          {surveyFields(surveySections[0].fields.slice(0, 3))}</>}
        <div className={inline ? "space-y-3" : "grid grid-cols-1 gap-4 sm:grid-cols-2"}>
          <Input id={fieldId("date_of_birth")} label={t("medical.birth")} type="date" calendarPurpose="birth-date" value={birth} onChange={event => setBirth(event.target.value)} className="min-h-11 text-base sm:text-sm" />
          <Input id={fieldId("sex")} label={t("medical.sex")} value={sex} onChange={event => setSex(event.target.value)} maxLength={32} className="min-h-11 text-base sm:text-sm" />
        </div>
        {inline && <><Input label={t("medical.patientAge")} value={age === null ? "" : String(age)} readOnly />
          {surveyFields(surveySections[0].fields.slice(3))}</>}
        {!sectionNavigation && addressField}
        {mode !== "correct" || inline ? <Input id={fieldId("iin")} readOnly={mode === "correct" || readOnly} label={t("medical.iin")} value={iin} onChange={event => setIin(event.target.value)} inputMode="numeric" pattern="[0-9]{12}" maxLength={12} className="min-h-11 text-base sm:text-sm" /> : null}
        {inline && surveySections.slice(1).map(section => <section key={section.label} className="space-y-3 border-t border-platforma-border pt-4">
          <h3 id={sectionId(section.label)} tabIndex={-1} className="font-semibold patient-data-anchor">{t(`medical.${section.label}`)}</h3>
          {sectionNavigation && section.label === "patientResidence" && addressField}
          {surveyFields(section.fields)}
        </section>)}
      </> : null}
      {mode === "correctIin" ? <Input id={fieldId("iin")} label={t("medical.correction.proposedIin")} value={iin} onChange={event => setIin(event.target.value)} inputMode="numeric" pattern="[0-9]{12}" maxLength={12} /> : null}
      {!readOnly && (mode === "preliminary" || mode === "correct" || mode === "correctIin") ? <Textarea label={t("medical.reason")} required value={reason} onChange={event => setReason(event.target.value)} maxLength={2000} className="text-base sm:text-sm" /> : null}
      {needsProtocol ? protocolError ? <ErrorState message={getApiErrorMessage(protocolError)} action={<Button type="button" variant="secondary" onClick={() => setAttempt(value => value + 1)}>{t("common.retry")}</Button>} /> : !protocol ? <LoadingState /> : <>
        <Select label={t("medical.method")} value={method} options={protocol.methods.map(item => ({ value: item.code, label: item.label[language] }))}
          onChange={event => { setMethod(event.target.value); setFields({}); }} />
        {selectedMethod?.fields.map(field => <Textarea key={field.code} label={field.label[language]} required={field.required}
          maxLength={field.max_length} value={fields[field.code] ?? ""} className="text-base sm:text-sm"
          onChange={event => setFields(current => ({ ...current, [field.code]: event.target.value }))} />)}
      </> : null}
    </fieldset>
    {error ? <ErrorState message={conflict ? t("medical.conflict") : getApiErrorMessage(error)} /> : null}
    {!readOnly && <div className="flex flex-wrap justify-end gap-2">
      {!inline && <Button type="button" variant="secondary" size="lg" disabled={pending} onClick={onCancel}>{t("common.cancel")}</Button>}
      <Button type="submit" size="lg" isLoading={pending} disabled={conflict || (needsProtocol && (!protocol || !!protocolError || !selectedMethod))}>
        {t(mode === "verify" ? "medical.verify" : "common.save")}
      </Button>
    </div>}
  </form>;
}
