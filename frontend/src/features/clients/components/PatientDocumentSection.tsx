import type { ReactNode } from "react";
import type { ClinicalReadScope } from "../../../api/medicalClinical";
import { EntityAttachmentsPanel } from "../../../components/crm/drawers/EntityAttachmentsPanel";
import { Tabs } from "../../../components/ui/Tabs";
import { useI18n } from "../../../lib/i18n";
import type { Appointment, CrmCardPayload } from "../../../types";
import { PatientRecordPreview } from "../../medical/PatientRecordPreview";
import { PatientDocuments } from "../../medical/documents/DocumentWorkspace";
import { MedicalFilesWorkspace, type MedicalFilesState } from "../../medical/files/MedicalFilesWorkspace";

export default function PatientDocumentSection({
  patientPage, active, scope, unavailable, appointments, card, clientId, canEdit, fileTooth,
  onEditor, onState, onDenied, onChange, returnTo,
}: {
  patientPage: boolean; active: string; returnTo: string; scope?: ClinicalReadScope; unavailable: ReactNode;
  appointments: Appointment[]; card: CrmCardPayload; clientId: number; canEdit: boolean; fileTooth?: number;
  onEditor: (value: boolean) => void; onState: (state: MedicalFilesState) => void;
  onDenied: () => void; onChange: (next: string) => void;
}) {
  const { t } = useI18n();
  const options = [
    { value: "medical", label: t("clients.pageMedicalDocuments") },
    { value: "files", label: t("medical.files.title") },
    ...(patientPage ? [{ value: "form058", label: "058/у" }] : [{ value: "crm", label: t("clients.pageCrmAttachments") }]),
  ];
  return <>
    <Tabs value={active} options={options} className="patient-subtabs" idPrefix="patient-documents"
      ariaLabel={t("medical.documents.title")} onChange={onChange} />
    {options.map(item => <div key={item.value} role="tabpanel" className="patient-clinical-content" hidden={active !== item.value}
      id={`patient-documents-panel-${item.value}`} aria-labelledby={`patient-documents-tab-${item.value}`}>
      {active === item.value && (item.value === "crm" ?
        <EntityAttachmentsPanel data={card} entity={{ type: "client", id: clientId }} readOnly={!canEdit} /> : !scope ? unavailable :
        item.value === "files" ? <MedicalFilesWorkspace scope={scope} active patientPresentation={patientPage}
          initialTooth={patientPage ? undefined : fileTooth} onState={onState} onDenied={onDenied} /> :
        item.value === "form058" ? <PatientRecordPreview scope={scope} clientId={clientId} returnTo={returnTo} /> :
          <PatientDocuments scope={scope} onEditor={onEditor} appointments={appointments} />)}
    </div>)}
  </>;
}
