import { dentalNotificationCopy } from "./dentalNotificationCopy.ts";
import { dentalAppointmentCopy } from "./dentalAppointmentCopy.ts";
import { dentalStaffTemplate } from "./dentalStaffCopy.ts";
import type { Language } from "../../lib/i18n";

// Provider/API clients and public copy stay neutral.
const patientNamespaces = new Set([
  "clients", "client", "appointments", "appointment", "calendar", "records", "crm",
  "plans", "planMoney", "planCorrection", "medical", "forms", "validation", "crmCard",
  "search", "command", "leads", "deals", "payments", "tasks", "timeline", "inbox",
  "leadForm", "clinicCrm", "taskWorkspace", "planClosure", "finance",
]);
const patientKeys = new Set(["nav.clients", "nav.group.clients", "nav.group.dailyHint", "common.client", "header.search"]);
for (const key of ["crmSource", "addPatient", "savePatient", "newPatientConsent", "patientCreated", "existingPatient", "patientNotInAudience"]) {
  patientKeys.add(`outreach.workspace.${key}`);
}

export function patientTemplate(key: string, template: string, language?: Language): string {
  const notificationCopy = language ? dentalNotificationCopy[language] : undefined;
  if (notificationCopy && Object.prototype.hasOwnProperty.call(notificationCopy, key)) return notificationCopy[key];
  const copy = language ? dentalAppointmentCopy[language] : undefined;
  const appointmentTemplate = copy && Object.prototype.hasOwnProperty.call(copy, key) ? copy[key] : undefined;
  const workspaceTemplate = language ? dentalStaffTemplate(key, appointmentTemplate ?? template, language) : template;
  if (!appointmentTemplate && !patientNamespaces.has(key.split(".")[0]) && !patientKeys.has(key) && !key.startsWith("voice.command.")) return workspaceTemplate;
  // Interpolation happens afterwards: names, notes, and other user data are never rewritten.
  return workspaceTemplate.split(/(\{[^}]+\})/g).map(part => {
    if (part.startsWith("{")) return part;
    return part
      .replace(/Клиентская база/g, "База пациентов")
      .replace(/клиентская база/g, "база пациентов")
      .replace(/(?<!\p{L})клиент/giu, word => word[0] === "К" ? "Пациент" : "пациент")
      .replace(/\b(clients?|customers?)\b/gi, word => {
        const plural = word.toLowerCase().endsWith("s");
        const noun = plural ? "patients" : "patient";
        return word[0] === word[0].toUpperCase() ? noun[0].toUpperCase() + noun.slice(1) : noun;
      });
  }).join("");
}

export { patientRoute } from "./patientRoute.ts";
