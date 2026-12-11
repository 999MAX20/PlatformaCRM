import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { clientsApi } from "../../api/clients";
import { normalizeAppError } from "../../api/appError";
import { medicalPatientsApi } from "../../api/medicalPatients";
import { useAuth } from "../../features/auth/AuthProvider";
import { PatientIdentityForm } from "../../features/medical/PatientIdentityForm";
import { useI18n } from "../../lib/i18n";
import { hasPermission } from "../../lib/permissions";
import { Input } from "../ui/Input";
import { Button } from "../ui/Button";
import { Modal } from "../ui/Modal";
import { Select } from "../ui/Select";
import { ClientPicker } from "./ClientPicker";
import { BookingWhatsAppLink } from "./BookingVisitExtras";

type LookupProps = {
  businessId: number; branchId?: number; clientId: number; locked: boolean;
  name?: string; onSelect: (id: number) => void; error?: string;
};

export function BookingPatientLookup({ businessId, branchId, clientId, locked, name, onSelect, error }: LookupProps) {
  const { t } = useI18n();
  const { user } = useAuth();
  const [identityEditor, setIdentityEditor] = useState<number>();
  const [identityPending, setIdentityPending] = useState(false);
  const canView = hasPermission(user, businessId, "clients", "view");
  const access = useQuery({
    queryKey: ["medical-patient-admin-access", businessId, branchId, user?.id],
    queryFn: ({ signal }) => medicalPatientsApi.access({ business_id: businessId, branch_id: branchId! }, signal),
    enabled: canView && !!branchId, retry: false,
  });
  const canReadProfile = !access.error && access.data?.actions.view === true;
  const client = useQuery({
    queryKey: ["clients", "picker-value", businessId, user?.id, String(clientId)],
    queryFn: () => clientsApi.get(clientId), enabled: !!clientId && canView, retry: false,
  });
  const person = !client.error && client.data?.business === businessId ? client.data : undefined;
  const profile = useQuery({
    queryKey: ["booking-patient", businessId, branchId, user?.id, clientId],
    queryFn: ({ signal }) => medicalPatientsApi.byClient(clientId, { business_id: businessId, branch_id: branchId! }, signal),
    enabled: !!person && canReadProfile, retry: false,
  });
  const identification = profile.error ? undefined : profile.data;
  const missingIin = canReadProfile && (profile.isSuccess && !identification?.iin ||
    normalizeAppError(profile.error).category === "not_found");
  const identityMode = missingIin && identification?.identity_status === "unverified" && access.data?.actions.update ? "preliminary"
    : missingIin && !identification && access.data?.actions.create ? "create" : undefined;
  const demographics = identification?.demographics;
  const facts = [
    ["medical.booking.crmCard", person?.id ? `№ ${person.id}` : ""],
    ["medical.birth", demographics?.date_of_birth],
    ["medical.sex", demographics?.sex === "male" || demographics?.sex === "female" ? t(`medical.booking.${demographics.sex}`) : demographics?.sex],
    ["medical.address", demographics?.address],
    ["medical.iin", identification?.iin ? `•••• ${identification.iin.slice(-4)}` : ""],
    ["calendar.card.patientSource", person?.source_detail],
    ["calendar.card.mother_phone", demographics?.mother_phone],
    ["calendar.card.father_phone", demographics?.father_phone],
  ];
  const note = hasPermission(user, businessId, "clients", "view_notes") ? person?.notes : undefined;

  return <div className="space-y-3">
    {locked ? <Input label={t("appointment.client")} value={person?.full_name || name || ""} readOnly />
      : <>
        <ClientPicker businessId={businessId} label={t("medical.booking.draft.patientLookup")} value={clientId ? String(clientId) : ""}
          bookingIdentifiers={{ medicalBranch: canReadProfile ? branchId : undefined }}
          placeholder={t("calendar.card.patientSearch")} onChange={value => onSelect(Number(value))} error={error} />
      </>}
    {person && <section aria-label={t("medical.booking.selectedCard")} className="space-y-3 rounded-control bg-surface-muted p-3 text-sm">
      <div className="flex items-end justify-between gap-2">
        <div className="min-w-0 break-words">
          <h4 className="font-semibold">{person.full_name}</h4>
          {person.phone && <p>{person.phone}</p>}
        </div>
        <BookingWhatsAppLink phone={person.phone} />
      </div>
      <dl className="grid min-w-0 gap-2 sm:grid-cols-2">
        {facts.filter(([, value]) => value).map(([key, value]) => <div key={key} className="min-w-0 break-words">
          <dt className="text-platforma-subtle">{t(String(key))}</dt><dd>{value}</dd>
        </div>)}
      </dl>
      {note && <p className="whitespace-pre-wrap break-words"><span className="block text-platforma-subtle">{t("calendar.card.patientNotes")}</span>{note}</p>}
      {identityMode && <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="secondary" size="sm"
          onClick={() => setIdentityEditor(person.id)}>{t("medical.preparation.enterData")}</Button>
      </div>}
    </section>}
    {identityEditor === clientId && branchId && person && identityMode && <Modal open title={t("medical.pagePatientData")} size="lg"
      closeOnBackdrop={false} onClose={() => { if (!identityPending) setIdentityEditor(undefined); }}>
      <PatientIdentityForm key={`${clientId}:${branchId}`} mode={identityMode} patient={identification || null} clientId={clientId}
        clientName={person.full_name} scope={{ business_id: businessId, branch_id: branchId }}
        onDraft={({ pending }) => setIdentityPending(pending)}
        onCancel={() => setIdentityEditor(undefined)}
        onDenied={() => { setIdentityPending(false); setIdentityEditor(undefined); void access.refetch(); }}
        onSaved={() => { setIdentityPending(false); setIdentityEditor(undefined); void profile.refetch(); }} />
    </Modal>}
  </div>;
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
