import { useCrmConfirm } from "../../components/actions/useCrmConfirm";
import { useEffect, useId, useImperativeHandle, useRef, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import axios from "axios";
import { useMutation } from "@tanstack/react-query";
import { medicalPatientsApi, type PatientRegistration, type PatientScope, type PatientSearchKind } from "../../api/medicalPatients";
import { getApiErrorMessage } from "../../api/client";
import { Button } from "../../components/ui/Button";
import { BookingWhatsAppLink } from "../../components/forms/BookingVisitExtras";
import { isMinorOnVisit } from "../../components/forms/bookingDateRules";
import { Input } from "../../components/ui/Input";
import { Textarea } from "../../components/ui/Textarea";
import { Select } from "../../components/ui/Select";
import { ErrorState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import type { Client } from "../../types";
import type { RoleDraftState } from "./roles/MedicalRoleCommand";

export type BookingRegistrationHandle = { register: () => Promise<number | undefined> };

export function PatientRegistrationForm({ scope, initialKind, initialQuery, hasMatches, guard, onCancel, onSaved, onDenied, onDraft, calendarDetails, canWriteNotes, booking }: {
  scope: PatientScope; initialKind: PatientSearchKind; initialQuery: string; hasMatches: boolean;
  guard: { current: RoleDraftState }; onCancel: () => void; onSaved: (clientId: number) => void; onDenied: () => void;
  onDraft?: (value: RoleDraftState) => void;
  calendarDetails?: boolean; canWriteNotes?: boolean;
  booking?: { child: boolean; visitDate?: string; control: Ref<BookingRegistrationHandle>; submitAppointment: () => void;
    source?: string; notesTarget?: HTMLElement | null; checkingScope?: boolean;
    onPreview?: (preview: { birth?: string; maskedIin?: string; incompleteIin?: boolean; representative?: string; relationship?: string }) => void;
    onExistingSelected?: (clientId: number) => void;
    onPhone?: (phone: string) => void;
    onBasicField: (field: keyof Pick<Client, "full_name" | "phone" | "email" | "source_detail" | "notes">, value: string) => void };
}) {
  const confirmCrm = useCrmConfirm();
  const { t } = useI18n();
  const initial = { full_name: initialKind === "name" ? initialQuery : "", phone: initialKind === "phone" ? initialQuery : "",
    email: initialKind === "email" ? initialQuery : "", birth: initialKind === "birth" ? initialQuery : "",
    iin: initialKind === "iin" ? initialQuery : "", sex: "", address: "", source: "", notes: "",
    mother_name: "", mother_phone: "", father_name: "", father_phone: "" };
  const [values, setValues] = useState(initial);
  const formId = useId();
  const [child, setChild] = useState(false);
  const [relationship, setRelationship] = useState<"mother" | "father">("mother");
  const [useRepresentativePhone, setUseRepresentativePhone] = useState(false);
  const element = useRef<HTMLFormElement>(null);
  const [reviewMatches, setReviewMatches] = useState(hasMatches);
  const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const lookup = useMutation({
    gcTime: 0,
    mutationFn: (lookupScope: PatientScope & { query: string }) => medicalPatientsApi.resolve({
      ...lookupScope, kind: "iin", include_archived: false, offset: 0, limit: 10 }),
  });
  const currentLookup = lookup.variables?.query === values.iin && lookup.variables.business_id === scope.business_id &&
    lookup.variables.branch_id === scope.branch_id;
  const request = useRef<AbortController | null>(null);
  const retry = useRef<{ fingerprint: string; key: string } | null>(null);
  const isChild = booking ? booking.child || isMinorOnVisit(values.birth, booking.visitDate) : child;
  const representativePhone = values[`${relationship}_phone`];
  const contactPhone = booking && isChild && useRepresentativePhone ? representativePhone : values.phone;
  const onPhone = booking?.onPhone;
  useEffect(() => { onPhone?.(contactPhone); }, [contactPhone, onPhone]);
  const onPreview = booking?.onPreview;
  const representative = values[`${relationship}_name`];
  const maskedIin = /^\d{12}$/.test(values.iin) ? `•••• ${values.iin.slice(-4)}` : undefined;
  const incompleteIin = !!values.iin && !maskedIin;
  useEffect(() => {
    onPreview?.({ birth: values.birth, maskedIin, incompleteIin, representative: isChild ? representative : undefined, relationship: isChild ? relationship : undefined });
  }, [values.birth, isChild, maskedIin, incompleteIin, onPreview, relationship, representative]);
  const dirty = confirmed || useRepresentativePhone || JSON.stringify(values) !== JSON.stringify(initial);
  guard.current.dirty = dirty;
  useEffect(() => { onDraft?.({ dirty, pending }); }, [dirty, pending, onDraft]);
  useEffect(() => () => { request.current?.abort(); guard.current = { dirty: false, pending: false }; }, [guard]);
  async function submit() {
    if (booking?.checkingScope || request.current || conflict || (reviewMatches && !confirmed) || !element.current?.reportValidity()) return;
    const { mother_name, mother_phone, father_name, father_phone } = values;
    const source = booking?.source ?? values.source;
    const payload: PatientRegistration = { ...scope, full_name: values.full_name,
      phone: contactPhone, email: values.email,
      ...(calendarDetails && source ? { source_detail: source } : {}),
      ...(calendarDetails && canWriteNotes && values.notes ? { notes: values.notes } : {}),
      demographics: { ...(values.birth ? { date_of_birth: values.birth } : {}), ...(values.sex ? { sex: values.sex } : {}),
        ...(values.address ? { address: values.address } : {}),
        ...(calendarDetails && isChild ? { mother_name, mother_phone, father_name, father_phone } : {}) },
      iin: values.iin || null, confirmed_separate_person: confirmed };
    const fingerprint = JSON.stringify(payload);
    if (retry.current?.fingerprint !== fingerprint) retry.current = { fingerprint, key: crypto.randomUUID() };
    const controller = new AbortController(); request.current = controller;
    guard.current.pending = true; setPending(true); setError(null);
    try {
      const result = await medicalPatientsApi.register(payload, retry.current.key, controller.signal);
      if (!controller.signal.aborted) {
        guard.current = { dirty: false, pending: false };
        onSaved(result.client_id);
        return result.client_id;
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      const status = axios.isAxiosError(cause) ? cause.response?.status : undefined;
      if (status === 401 || status === 403) onDenied();
      else if (axios.isAxiosError(cause) && cause.response?.data?.code === "patient_matches_require_review") {
        setReviewMatches(true); setConfirmed(false);
      } else { setError(cause); setConflict(status === 409); }
    } finally {
      request.current = null; guard.current.pending = false;
      if (!controller.signal.aborted) setPending(false);
    }
  }
  useImperativeHandle(booking?.control, () => ({ register: submit }));
  async function cancel() {
    if (pending || (guard.current.dirty && !(await confirmCrm(t("medical.clinical.discard"))))) return;
    onCancel();
  }
  function change(key: keyof typeof values, value: string) {
    setValues(current => ({ ...current, [key]: value }));
    setConfirmed(false);
    if (key === "full_name" || key === "phone" || key === "email" || key === "source" || key === "notes") {
      booking?.onBasicField(key === "source" ? "source_detail" : key, value);
    }
  }
  const notes = canWriteNotes && <Textarea form={formId} rows={booking ? 2 : undefined} className={booking ? "min-h-16 py-1.5" : undefined} disabled={pending || conflict} label={t("calendar.card.patientNotes")} value={values.notes}
    onChange={event => change("notes", event.target.value)} maxLength={2000} />;
  return <form id={formId} ref={element} className="space-y-3" autoComplete="off" onSubmit={event => {
    event.preventDefault();
    if (booking) booking.submitAppointment();
    else void submit();
  }} data-testid="patient-registration">
    <fieldset disabled={booking?.checkingScope || pending || conflict} className="min-w-0 space-y-3">
      {booking ? <div className="grid min-w-0 grid-cols-2 gap-2">
        <div className="col-span-2"><Input data-booking-field="name" label={t("medical.fullName")} placeholder={t("medical.booking.draft.nameHint")} value={values.full_name}
          onChange={event => change("full_name", event.target.value)} required maxLength={255} /></div>
        <div className="col-span-2 flex items-end gap-2"><div className="min-w-0 flex-1">
          <Input label={t("medical.booking.draft.contactPhone")} placeholder="+7 (___) ___-__-__" value={values.phone}
            onChange={event => change("phone", event.target.value)} type="tel" maxLength={32} />
        </div><BookingWhatsAppLink phone={values.phone} disabled={pending || conflict} /></div>
        <Input label={t("medical.birth")} value={values.birth} onChange={event => change("birth", event.target.value)} type="date" calendarPurpose="birth-date" />
        <Select label={t("medical.sex")} value={values.sex} onChange={event => change("sex", event.target.value)}
          options={[{ value: "", label: t("medical.booking.unspecified") }, { value: "female", label: t("medical.booking.female") }, { value: "male", label: t("medical.booking.male") }]} />
        <Input data-booking-field="iin" label={t("medical.iin")} value={values.iin} required={isChild}
          onChange={event => change("iin", event.target.value)} inputMode="numeric" pattern="[0-9]{12}" maxLength={12} />
        <Input label={t("medical.address")} placeholder={t("medical.booking.draft.ifAvailable")} value={values.address}
          onChange={event => change("address", event.target.value)} maxLength={2000} />
        {!!maskedIin && booking.onExistingSelected && <div className="col-span-2 flex flex-wrap items-center gap-2">
          <Button type="button" variant="secondary" size="sm" disabled={!maskedIin || !booking.onExistingSelected}
            isLoading={lookup.isPending} onClick={() => lookup.mutate({ ...scope, query: values.iin })}>{t("medical.booking.draft.checkIin")}</Button>
          {currentLookup && lookup.error && <div className="w-full"><ErrorState inFlow error={lookup.error} /></div>}
          {currentLookup && lookup.data && (lookup.data.results.length ? <ul className="grid w-full gap-2">
            {lookup.data.results.map(match => <li key={match.client_id}>
              <Button type="button" variant="secondary" size="sm" onClick={() => booking.onExistingSelected?.(match.client_id)}>
                {match.full_name} № {match.client_id}
              </Button>
            </li>)}
          </ul> : <p className="w-full text-sm text-platforma-subtle" role="status">{t("medical.search.empty")}</p>)}
        </div>}
      </div> : <>
      <Input label={t("medical.fullName")} value={values.full_name} onChange={event => change("full_name", event.target.value)} required maxLength={255} />
      {calendarDetails && <Input label={t("medical.iin")} value={values.iin} onChange={event => change("iin", event.target.value)} inputMode="numeric" pattern="[0-9]{12}" maxLength={12} />}
      <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
        <Input label={t("medical.search.phone")} value={values.phone} onChange={event => change("phone", event.target.value)} type="tel" maxLength={32} />
        <Input label={t("medical.search.email")} value={values.email} onChange={event => change("email", event.target.value)} type="email" />
        <Input label={t("medical.birth")} value={values.birth} onChange={event => change("birth", event.target.value)} type="date" calendarPurpose="birth-date" />
        <Input label={t("medical.sex")} value={values.sex} onChange={event => change("sex", event.target.value)} maxLength={32} />
      </div>
      {calendarDetails ? <Input label={t("medical.address")} value={values.address} onChange={event => change("address", event.target.value)} maxLength={2000} />
        : <Textarea label={t("medical.address")} value={values.address} onChange={event => change("address", event.target.value)} maxLength={2000} />}
      </>}
      {calendarDetails ? <>
        {!booking && <Input label={t("calendar.card.patientSource")} value={values.source} onChange={event => change("source", event.target.value)} maxLength={255} />}
        {!booking && <label className="flex min-h-11 items-center gap-3 text-sm">
          <input type="checkbox" checked={child} onChange={event => setChild(event.target.checked)} className="platforma-focus-ring h-5 w-5 shrink-0 accent-brand-600" />
          {t("calendar.card.child")}
        </label>}
        {isChild && booking && <fieldset className="grid min-w-0 gap-3 border-t border-platforma-border pt-3 sm:grid-cols-2">
          <legend className="pr-2 text-sm font-semibold">{t("medical.booking.representative")}</legend>
          <label className="grid min-w-0 gap-1.5 text-sm font-medium">
            {t("medical.booking.relationship")}
            <select className="platforma-focus-ring min-h-10 w-full rounded-control border border-platforma-control bg-surface-card px-3"
              value={relationship} onChange={event => setRelationship(event.target.value === "father" ? "father" : "mother")}>
              <option value="mother">{t("medical.booking.mother")}</option>
              <option value="father">{t("medical.booking.father")}</option>
              <option value="guardian" disabled>{t("medical.booking.draft.guardian")}</option>
              <option value="other" disabled>{t("medical.booking.draft.otherRepresentative")}</option>
            </select>
          </label>
          <Input label={t("medical.booking.representativeName")} value={values[`${relationship}_name`]}
            onChange={event => change(`${relationship}_name`, event.target.value)} maxLength={255} />
          <Input label={t("medical.booking.representativePhone")} value={representativePhone} type="tel" maxLength={32}
            onChange={event => change(`${relationship}_phone`, event.target.value)} required={useRepresentativePhone} />
          <label className="flex min-h-11 items-center gap-2 self-end text-sm">
            <input type="checkbox" checked={useRepresentativePhone} onChange={event => setUseRepresentativePhone(event.target.checked)}
              className="platforma-focus-ring h-5 w-5 shrink-0 accent-brand-600" />{t("medical.booking.useRepresentativePhone")}
          </label>
          <p className="text-sm text-platforma-subtle sm:col-span-2">{t("medical.booking.representativeVerification")}</p>
        </fieldset>}
        {isChild && !booking && <fieldset className="grid min-w-0 gap-4 sm:grid-cols-2">
          <legend className="mb-2 text-sm font-semibold">{t("calendar.card.parentContacts")}</legend>
          {(["mother_name", "mother_phone", "father_name", "father_phone"] as const).map(field => (
            <Input key={field} label={t(`calendar.card.${field}`)} value={values[field]} onChange={event => change(field, event.target.value)}
              type={field.endsWith("_phone") ? "tel" : "text"} maxLength={field.endsWith("_phone") ? 32 : 255} />
          ))}
        </fieldset>}
        {booking ? (booking.notesTarget && createPortal(notes, booking.notesTarget)) : notes}
      </> : <Input label={t("medical.iin")} value={values.iin} onChange={event => change("iin", event.target.value)} inputMode="numeric" pattern="[0-9]{12}" maxLength={12} />}
      {reviewMatches ? <div className="space-y-2">
        <p role="status" className="text-sm text-platforma-text">{t("medical.registration.matches")}</p>
        <label className="flex min-h-11 items-center gap-3 text-sm text-platforma-text">
          <input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} className="platforma-focus-ring h-5 w-5 shrink-0 accent-brand-600" />
          {t("medical.registration.separate")}
        </label>
      </div> : null}
    </fieldset>
    {error ? <ErrorState inFlow={calendarDetails} message={conflict ? t("medical.registration.conflict") : getApiErrorMessage(error)} /> : null}
    {!booking && <div className="flex flex-wrap justify-end gap-2">
      <Button type="button" variant="secondary" size="lg" disabled={pending} onClick={cancel}>{t("common.cancel")}</Button>
      <Button type="submit" size="lg" isLoading={pending} disabled={conflict || (reviewMatches && !confirmed)}>{t("medical.registration.create")}</Button>
    </div>}
  </form>;
}
