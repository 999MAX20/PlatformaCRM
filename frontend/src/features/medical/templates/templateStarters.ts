import type { LibraryEntry, TemplateLanguage, TemplateSeed } from "../../../api/medicalTemplates";
import type { useI18n } from "../../../lib/i18n";
import { project } from "./templateLayout";

export const consentStarters = [
  "general", "hygiene", "implantation", "caries", "medication", "orthodontics",
  "prosthetics", "whitening", "periodontics", "endodontics", "surgery",
] as const;
export const otherStarters = ["agreement", "serviceAct", "adultQuestionnaire", "childQuestionnaire", "treatmentPlan"] as const;

type Starter = typeof consentStarters[number] | typeof otherStarters[number];
type Translate = ReturnType<typeof useI18n>["t"];

function isConsentStarter(starter: Starter): starter is typeof consentStarters[number] {
  return (consentStarters as readonly string[]).includes(starter);
}

export function templateStarterTitle(starter: Starter, t: Translate) {
  const name = t(`medical.templateStarters.${starter}`);
  return isConsentStarter(starter)
    ? `${t("medical.templateStarters.consent")} — ${name}` : name;
}

// Both creation routes use the server edition, including its exact visual blocks.
export function consentSeed(entry: LibraryEntry, language: TemplateLanguage, t: Translate): TemplateSeed | null {
  const starter = consentStarters.find(name => `${name}_consent` === entry.code);
  if (!starter || entry.group !== "consent" || !entry.layout || entry.revision !== 2) return null;
  return { title: templateStarterTitle(starter, t), layout: entry.layout, text: project(entry.layout),
    metadata: { language, category: t("medical.catalog.group.consent"), specialty: "", services: [] },
    library_source: { language, code: entry.code, revision: entry.revision } };
}

export function templateStarter(starter: typeof otherStarters[number], language: TemplateLanguage, t: Translate): TemplateSeed {
  const category = starter === "adultQuestionnaire" || starter === "childQuestionnaire"
    ? "questionnaire" : starter;
  const sections = {
    questionnaire: ["visitReason", "priorCare", "medicationsAndAllergies"],
    agreement: ["serviceScope", "terms", "representatives"],
    serviceAct: ["providedServices", "remarks", "representatives"],
    treatmentPlan: ["treatmentGoals", "stages", "alternatives", "followUp"],
  }[category];
  const sheetHeader = [
    `${t("medical.fields.clinicName")} — {{clinic.name}}`,
    `${t("medical.fullName")} — {{patient.full_name}}`,
    `${t("medical.fields.doctorName")} — {{doctor.full_name}}`,
    `${t("medical.fields.encounterDate")} — {{encounter.date}}`,
  ].join("\n");
  return {
    title: templateStarterTitle(starter, t),
    metadata: { language, specialty: "", services: [],
      category: t(category === "questionnaire" ? "medical.templateStarters.questionnaires" : `medical.templateStarters.${category}`) },
    text: [sheetHeader, ...sections.map(key => `${t(`medical.templateStarters.section.${key}`)}\n______________________________`),
      t("medical.templateStarters.signatureLines")].join("\n\n"),
  };
}
