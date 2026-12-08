import { Select } from "../../../components/ui/Select";
import { useI18n } from "../../../lib/i18n";
import { useActionConfirm } from "../../../components/actions/ActionConfirmProvider";
import type { SettingsGroupKey } from "../settingsConfig";

type Section = { id: string; label: string; };
type Props = {
  activeSettingsSection: string;
  setActiveSettingsSection: (id: string) => void;
  translatedSettingsGroups: { key: SettingsGroupKey; label: string; sections: Section[]; }[];
  translatedSettingsSections: Section[];
  navigationTitle: string;
  employeeDraft: { dirty: boolean; pending: boolean };
};

export function SettingsNavigation({ activeSettingsSection, setActiveSettingsSection, translatedSettingsGroups, translatedSettingsSections, navigationTitle, employeeDraft }: Props) {
  const { t } = useI18n();
  const confirm = useActionConfirm();
  async function navigate(section: string) {
    if (section === activeSettingsSection || employeeDraft.pending) return;
    if (employeeDraft.dirty && !(await confirm({ title: t("taskWorkspace.discardTitle"),
      confirmLabel: t("taskWorkspace.discard"), cancelLabel: t("taskWorkspace.keepEditing"), tone: "warning" })).confirmed) return;
    setActiveSettingsSection(section);
    window.location.hash = section;
  }
  return <aside className="min-w-0 lg:sticky lg:top-20 lg:self-start">
    <div className="lg:hidden"><Select label={navigationTitle} value={activeSettingsSection === "roles" ? "team-access" : activeSettingsSection}
      onChange={event => void navigate(event.target.value)}
      options={translatedSettingsSections.map(section => ({ value: section.id, label: section.label }))} /></div>
    <nav aria-label={navigationTitle} className="hidden space-y-5 py-1 lg:block">
      {translatedSettingsGroups.map(group => <div key={group.key}>
        <div className="space-y-2">
          {group.sections.map(section => <a key={section.id} href={"#" + section.id}
            aria-current={(activeSettingsSection === section.id || activeSettingsSection === "roles" && section.id === "team-access") ? "page" : undefined}
            className={"platforma-focus-ring flex min-h-11 items-center rounded-control px-3 py-2 text-sm font-semibold transition-colors " + ((activeSettingsSection === section.id || activeSettingsSection === "roles" && section.id === "team-access") ? "bg-brand-50 text-brand-700" : "text-platforma-subtle hover:bg-surface-hover hover:text-platforma-text")}
            onClick={event => {
              if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              void navigate(section.id);
            }}>
            {section.label}
          </a>)}
        </div>
      </div>)}
    </nav>
  </aside>;
}
