import { BookingReadFailure } from "./BookingReadFailure";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useRef, useState } from "react";
import { clientsApi } from "../../api/clients";
import { normalizeAppError } from "../../api/appError";
import { medicalClinicalApi } from "../../api/medicalClinical";
import { medicalPatientsApi, type PatientAdministration, type PatientScope } from "../../api/medicalPatients";
import type { BookingContacts } from "../../types/crm";
import type { BookingContactControls } from "./BookingVisitExtras";
import { useActionConfirm } from "../actions/ActionConfirmProvider";
import { useAuth } from "../../features/auth/AuthProvider";
import { PatientIdentityForm } from "../../features/medical/PatientIdentityForm";
import { useI18n } from "../../lib/i18n";
import { hasPermission } from "../../lib/permissions";
import { Input } from "../ui/Input";
import { Button } from "../ui/Button";
import { Modal } from "../ui/Modal";
import { Select } from "../ui/Select";
import { ClientPicker } from "./ClientPicker";
import { VisitContact, VisitDemographics, VisitIdentity, VisitCardActions, VisitRecordNumber } from "./BookingVisit";

type LookupProps = {
  businessId: number; branchId?: number; clientId: number; locked: boolean;
  contacts: BookingContacts; contactEditor?: BookingContactControls; firstVisit?: ReactNode; patientStatus?: ReactNode; openCard?: () => void;
  probeEditor?: ReactNode;
  name?: string; onSelect: (id: number) => void; error?: string;
};

export function BookingPatientLookup({ businessId, branchId, clientId, locked, name, probeEditor, contacts, contactEditor, firstVisit, patientStatus, openCard, onSelect, error }: LookupProps) {
  const { t } = useI18n();
  const { user } = useAuth();
  const canView = hasPermission(user, businessId, "clients", "view");
  const access = useQuery({
    queryKey: ["medical-patient-admin-access", businessId, branchId, user?.id],
    queryFn: ({ signal }) => medicalPatientsApi.access({ business_id: businessId, branch_id: branchId! }, signal),
    enabled: canView && !!branchId, retry: false,
  });
  const canReadProfile = canView && !!branchId && !access.error && access.data?.business_id === businessId &&
    access.data.branch_id === branchId && access.data.actions.view === true;
  const client = useQuery({
    queryKey: ["clients", "picker-value", businessId, user?.id, String(clientId)],
    queryFn: () => clientsApi.get(clientId), enabled: !!clientId && canView, retry: false,
  });
  const person = canView && !client.error && client.data?.business === businessId && client.data.id === clientId ? client.data : undefined;
  const profile = useQuery({
    queryKey: ["booking-patient", businessId, branchId, user?.id, clientId],
    queryFn: ({ signal }) => medicalPatientsApi.byClient(clientId, { business_id: businessId, branch_id: branchId! }, signal),
    enabled: !!person && canReadProfile, retry: false,
  });
  const identification = canReadProfile && !profile.error && profile.data?.business_id === businessId &&
    profile.data.client_id === clientId ? profile.data : undefined;
  const canEdit = identification?.identity_status === "unverified" && access.data?.actions.update === true;
  const canCreate = canReadProfile && !profile.data && profile.isError && normalizeAppError(profile.error).category === "not_found" &&
    access.data?.actions.create === true;
  const demographics = identification?.demographics;
  const canReadRecord = canReadProfile && user?.capabilities?.[String(businessId)]?.medical_workspace?.record_registry === true;
  const record = useQuery({
    queryKey: ["booking-active-record", businessId, user?.id, branchId, clientId, identification?.id],
    enabled: canReadRecord && !!branchId && !!identification && identification.client_id === clientId,
    retry: false, gcTime: 0,
    queryFn: async ({ signal }) => {
      // Use only clinical links returned for this client in the active branch.
      const entry = await medicalClinicalApi.clientAppointments({
        business_id: businessId, branch_id: branchId!, client_id: clientId,
      }, signal);
      const patient_id = identification!.id;
      const basis = entry.participation?.patient_id === patient_id ? { participation_id: entry.participation.id }
        : entry.results.length ? { appointment_id: entry.results[0].id } : null;
      if (!basis) return null;
      const overview = await medicalClinicalApi.overview({ business_id: businessId, patient_id, ...basis }, signal);
      return overview.patient_id === patient_id ? { number: overview.active_record?.number ?? null } : null;
    },
  });
  return <>
    {clientId ? !person && <Input label={t("appointment.client")} value={name || ""} readOnly /> : !locked && <>
        <ClientPicker key={[businessId, branchId, user?.id, canView].join(":")}
          businessId={businessId} label={t("medical.booking.draft.patientLookup")} value={clientId ? String(clientId) : ""}
          bookingIdentifiers={{ medicalBranch: canReadProfile ? branchId : undefined }}
          placeholder={t("calendar.card.patientSearch")} onChange={value => onSelect(Number(value))} error={error} />
      </>}
    {!!clientId && client.error && <BookingReadFailure error={client.error} busy={client.isFetching} retry={() => void client.refetch()} />}
    {!!person && canReadProfile && profile.error && normalizeAppError(profile.error).category !== "not_found" &&
      <BookingReadFailure error={profile.error} busy={profile.isFetching} retry={() => void profile.refetch()} />}
    {person && <section aria-label={t("medical.booking.selectedCard")} className="visit-stack text-sm">
      <VisitIdentity name={person.full_name} cardId={person.id} birth={demographics?.date_of_birth} />
      <VisitContact key={person.id} phone={person.phone} contacts={contacts} identity={identification} editor={contactEditor} />
      <div className="visit-pair">
        {patientStatus}
        {canReadRecord && !record.isError && <VisitRecordNumber number={record.data?.number} />}
      </div>
      {identification && <VisitDemographics identity={identification} contacts={contacts} />}
      <div className="visit-flags">{firstVisit}{probeEditor}</div>
      <VisitCardActions identity={identification} open={openCard} />
      {hasPermission(user, businessId, "clients", "view_notes") && !hasPermission(user, businessId, "clients", "edit_notes") && person.notes &&
        <p className="whitespace-pre-wrap break-words"><small>{t("calendar.card.patientNotes")}</small>{person.notes}</p>}
      {branchId && (canEdit || canCreate) && <BookingIdentityAction
        key={[user?.id, businessId, branchId, clientId, identification?.id].join(":")}
        scope={{ business_id: businessId, branch_id: branchId }} clientId={clientId} name={person.full_name}
        patient={identification ?? null} busy={client.isFetching || access.isFetching || profile.isFetching}
        onDenied={() => void access.refetch()} onSaved={() => void profile.refetch()} />}
    </section>}
  </>;
}

function BookingIdentityAction({ scope, clientId, name, patient, busy, onDenied, onSaved }: {
  scope: PatientScope; clientId: number; name: string; patient: PatientAdministration | null;
  busy: boolean; onDenied: () => void; onSaved: () => void;
}) {
  const { t } = useI18n();
  const confirm = useActionConfirm();
  const guard = useRef({ dirty: false, pending: false });
  // Keep the opened revision with its draft even if the profile refetches in the background.
  const [initial, setInitial] = useState<PatientAdministration | null>();

  async function cancel() {
    if (guard.current.pending) return;
    if (guard.current.dirty && !(await confirm({
      title: t("actions.discardTitle"), description: t("actions.discardDescription"),
      confirmLabel: t("taskWorkspace.discard"), cancelLabel: t("booking.stay"), tone: "brand",
    })).confirmed) return;
    if (!guard.current.pending) setInitial(undefined);
  }

  return <>
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="secondary" size="sm" aria-haspopup="dialog" disabled={busy}
        onClick={() => setInitial(patient)}>{t(patient?.iin ? "medical.edit" : "medical.preparation.enterData")}</Button>
    </div>
    {initial !== undefined && <Modal open title={t("medical.pagePatientData")} size="lg" fitVisualViewport
      closeOnBackdrop={false} onClose={() => void cancel()}>
      <PatientIdentityForm mode={initial ? "preliminary" : "create"} patient={initial} clientId={clientId}
        clientName={name} scope={scope} onDraft={state => { guard.current = state; }}
        onCancel={() => void cancel()}
        onDenied={() => { setInitial(undefined); onDenied(); }}
        onSaved={() => { setInitial(undefined); onSaved(); }} />
    </Modal>}
  </>;
}

export function BookingSchedulingOptions({ assistant, setAssistant, assistants, disabled }: {
  assistant: string; setAssistant: (value: string) => void;
  assistants: Array<{ id: number; name: string }>; disabled: boolean;
}) {
  const { t } = useI18n();
  return <Select portal label={t("medical.booking.assistant")} value={assistant} disabled={disabled}
    onChange={event => setAssistant(event.target.value)}
    options={[{ value: "", label: t(assistants.length ? "medical.booking.unspecified" : "medical.booking.draft.noAssistants") },
      ...assistants.map(row => ({ value: row.id, label: row.name }))]} />;
}
