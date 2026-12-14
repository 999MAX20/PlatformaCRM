import { useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { useLocation } from "react-router";
import { DocumentPanels } from "../../dentalWorkspace/DocumentPanels";
import { PatientScope } from "../../dentalWorkspace/PatientScope";
import type { ClinicalReadScope } from "../../../api/medicalClinical";
import { EntityAttachmentsPanel } from "../../../components/crm/drawers/EntityAttachmentsPanel";
import { Tabs } from "../../../components/ui/Tabs";
import { useI18n } from "../../../lib/i18n";
import type { Appointment, CrmCardPayload } from "../../../types";
import { PatientRecordPreview } from "../../medical/PatientRecordPreview";
import { PatientDocuments } from "../../medical/documents/DocumentWorkspace";
import { MedicalFilesWorkspace, type MedicalFilesState } from "../../medical/files/MedicalFilesWorkspace";

export default function PatientDocumentSection({
  patientPage, active, scope, unavailable, appointments, card, clientId, canEdit, fileTooth, canReadFiles, canReadDocuments,
  onEditor, onState, onDenied, onChange, returnTo,
}: {
  canReadFiles: boolean; canReadDocuments: boolean;
  patientPage: boolean; active: string; returnTo: string; scope?: ClinicalReadScope; unavailable: ReactNode;
  appointments: Appointment[]; card: CrmCardPayload; clientId: number; canEdit: boolean; fileTooth?: number;
  onEditor: (value: boolean) => void; onState: (state: MedicalFilesState) => void;
  onDenied: () => void; onChange: (next: string) => void;
}) {
  const { t } = useI18n();
  const page = useContext(PatientScope);
  const location = useLocation();
  const [medical, setMedical] = useState({ dirty: false, pending: false });
  const [ordinaryDirty, dirty] = useState(false);
  const [ordinaryPending, pending] = useState(false);
  useEffect(() => {
    if (page) onState({ dirty: medical.dirty || ordinaryDirty, pending: medical.pending || ordinaryPending });
  }, [!!page, medical.dirty, medical.pending, ordinaryDirty, ordinaryPending, onState]);
  const update = useCallback((state: MedicalFilesState) => setMedical(state), []);
  if (page && patientPage) {
    if (!scope) return <div className="pv-native">{unavailable}</div>;
    const tooth = Number(new URLSearchParams(location.search).get("tooth")) || undefined;
    return <DocumentPanels
      forms={canReadDocuments && <PatientRecordPreview scope={scope} clientId={clientId}
        returnTo={location.pathname + location.search} />}
      files={canReadFiles && <>
        <MedicalFilesWorkspace key={tooth ?? "all"} scope={scope} active entityPage patientPresentation
          initialTooth={tooth} onState={update} onDenied={onDenied} />
        <details className="block-ui">
          <summary>{t("clients.pageCrmAttachments")}</summary>
          <div className="pv-native"><EntityAttachmentsPanel data={card} entity={{ type: "client", id: clientId }}
            onPendingChange={pending} onDirtyChange={dirty} readOnly={!canEdit} /></div>
        </details>
      </>}>
      {canReadDocuments && <PatientDocuments scope={scope} onEditor={onEditor} appointments={appointments} />}
    </DocumentPanels>;
  }
  const options = [
    ...(canReadDocuments ? [{ value: "medical", label: t("clients.pageMedicalDocuments") }] : []),
    ...(canReadFiles ? [{ value: "files", label: t("medical.files.title") }] : []),
    ...(patientPage && canReadDocuments ? [{ value: "form058", label: "058/у" }] : []),
    ...(!patientPage ? [{ value: "crm", label: t("clients.pageCrmAttachments") }] : []),
  ];
  if (!options.length) return null;
  const selected = options.some(item => item.value === active) ? active : options[0].value;
  return <>
    <Tabs value={selected} options={options} className="patient-subtabs" idPrefix="patient-documents"
      ariaLabel={t("medical.documents.title")} onChange={onChange} />
    {options.map(item => <div key={item.value} role="tabpanel" className="patient-clinical-content" hidden={selected !== item.value}
      id={`patient-documents-panel-${item.value}`} aria-labelledby={`patient-documents-tab-${item.value}`}>
      {selected === item.value && (item.value === "crm" ?
        <EntityAttachmentsPanel data={card} entity={{ type: "client", id: clientId }} readOnly={!canEdit} /> : !scope ? unavailable :
        item.value === "files" ? <MedicalFilesWorkspace scope={scope} active patientPresentation={patientPage}
          initialTooth={patientPage ? undefined : fileTooth} onState={onState} onDenied={onDenied} /> :
        item.value === "form058" ? <PatientRecordPreview scope={scope} clientId={clientId} returnTo={returnTo} /> :
          <PatientDocuments scope={scope} onEditor={onEditor} appointments={appointments} />)}
    </div>)}
  </>;
}
