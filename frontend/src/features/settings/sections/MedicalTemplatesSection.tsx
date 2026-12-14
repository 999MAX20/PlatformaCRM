import { useSearchParams } from "react-router";
import { TemplateWorkspace } from "../../medical/templates/TemplateWorkspace";
import { SettingsSection } from "../components/SettingsLayout";
import type { SettingsModel } from "../useSettingsModel";

export function MedicalTemplatesSection({ model }: { model: SettingsModel }) {
  const [params] = useSearchParams();
  const tab = params.get("templates");
  const mode = tab === "rules" || tab === "reviews" || tab === "library" || tab === "common" || tab === "archive" || tab === "availability" ? tab : "personal";
  return <SettingsSection id="medical-templates" active={model.activeSettingsSection} title={model.t("settings.section.medical-templates")}>
    <div className="p-4 sm:p-5">{model.business ? <TemplateWorkspace key={model.business.id} businessId={Number(model.business.id)}
      active={model.activeSettingsSection === "medical-templates"} mode={mode} onDraft={model.setTemplateDraftState} /> : null}</div>
  </SettingsSection>;
}
