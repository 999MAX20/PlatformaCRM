import { FolderOpen } from "lucide-react";
import { createContext, useContext, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import { useI18n } from "../../lib/i18n";
import { useAuth } from "../auth/AuthProvider";
import { Button, Switch, useWidth } from "./elements";
import { VisitScope } from "./VisitScope";
import { PatientScope } from "./PatientScope";

type View = "medical" | "files" | "form";
export const DocumentPanel = createContext<{
  businessId: number; userId?: number; clientId?: number; appointmentId?: number; zone: string;
} | null>(null);

export function DocumentPanels({ forms, files, children, printOnly, recordFilesOnly }: {
  forms?: ReactNode; files?: ReactNode; children?: ReactNode; printOnly?: boolean; recordFilesOnly?: boolean;
}) {
  const visit = useContext(VisitScope);
  const patient = useContext(PatientScope);
  const { user } = useAuth();
  const { t } = useI18n();
  const width = useWidth();
  const location = useLocation();
  const navigate = useNavigate();
  const search = new URLSearchParams(location.search);
  const section = search.get("section");
  const view = search.get("form") === "058" || section === "form058" || section === "form" ? "form"
    : section === "files" ? "files" : "medical";
  const options = {
    ...(children ? { medical: t(width < 520 ? "dental.page.documents" :
      visit ? "dental.page.documentIn" : "clients.pageMedicalDocuments") } : {}),
    ...(files || recordFilesOnly ? { files: t("dental.page.files") } : {}),
    ...(forms ? { form: "058/у" } : {}),
  };
  const active: View = options[view] ? view : children ? "medical" : files ? "files" : "form";
  const selected = patient?.selected.visit;
  function setView(next: View) {
    if (next === active) return;
    search.delete("form");
    search.delete("tooth");
    if (next === "medical") search.delete("section");
    else search.set("section", next);
    navigate({ search: search.toString() }, { state: location.state });
  }
  const book = !printOnly && !!children && (visit?.templates || (selected && patient?.book ? () => patient.book?.(selected, "documents") : undefined));
  if (!visit && !patient) return null;
  const context = {
    businessId: visit?.visit.business ?? patient!.client.business, clientId: visit ? visit.visit.client || undefined : patient?.client.id,
    userId: user?.id, zone: visit?.zone ?? patient!.zone, appointmentId: visit?.visit.id,
  };
  return <DocumentPanel.Provider value={context}>
    {(Object.keys(options).length > 1 || book) && <div className="spread toolbar">
      {Object.keys(options).length > 1 && <Switch name={t("dental.page.documentSections")} value={active}
        opts={options as Record<View, string>} choose={setView} />}
      {book && <Button icon={FolderOpen} onClick={book} disabled={visit?.busy}>{t("dental.page.templates")}</Button>}
    </div>}
    <div className="stack" key={active} data-document-section={active}>
      {active === "medical" ? children : active === "files" ? <>
        {files}
        {visit && <div className="flex"><Button onClick={() => visit.select("files")} disabled={visit.busy}>
          {t("dental.page.recordFiles")}</Button></div>}
      </> : forms}
    </div>
  </DocumentPanel.Provider>;
}
