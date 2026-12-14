import { merchantRoutePermission, routeMetadata } from "../../app/routeMetadata";
import { canPracticePayment, hasPermission } from "../../lib/permissions";
import type { CurrentUser } from "../../types";
import { normalizeFormyName } from "./navigationCommand";
import { clinicHomePath } from "../medical/clinicHomePath";

export const learningTopics = {
  home: { route: "dashboard", target: '[data-testid="dashboard-upcoming"] h2' },
  calendar: { route: "calendar", target: '[data-appointment-id], [data-testid="page-primary-action"]' },
  records: { route: "appointments", target: '[data-formy-target="records-search"]' },
  patients: { route: "clients", target: '[data-testid="page-primary-action"]' },
  patient: { route: "clients", target: '[data-testid="client-reference-page"] nav a[href$="/medical-record"]' },
  visit: { route: "appointments", target: 'main a[href^="/app/patients/"]' },
  booking: { route: "appointments", target: '[data-testid="appointment-form"]' },
  tasks: { route: "tasks", target: '[data-testid="page-primary-action"]' },
  inbox: { route: "conversations", target: '[data-testid="inbox-workspace-ready"] h2, main h2' },
  agents: { route: "aiAgents", target: null },
  settings: { route: "settings", target: null },
  documents: { route: "documents", target: null },
  payments: { route: "payments", target: '[data-testid="payment-training-trigger"]' },
  analytics: { route: "analytics", target: null },
  automations: { route: "automations", target: null },
  services: { route: "services", target: 'main [data-testid="management-workspace"] h2, [data-testid="page-primary-action"]' },
  hours: { route: "workingHours", target: 'main [data-testid="management-workspace"] h2, main h2' },
  shifts: { route: "workingHours", target: "main h2" },
  team: { route: "settings", target: '[data-testid="page-primary-action"], main h2' },
  assistant: { route: "appointments", target: null },
} as const;
export type LearningTopic = keyof typeof learningTopics;
export type ClinicSetupTopic = "team" | "services" | "hours" | "shifts";
const clinicSetupResources = { team: "settings", services: "clinic_services", hours: "clinic_schedule", shifts: "clinic_schedule" } as const;

export function learningTopicPath(id: LearningTopic) {
  if (id === "assistant") return clinicHomePath("assistant");
  if (id === "team") return "/app/business/staff";
  if (id === "shifts") return "/app/business/shifts";
  return routeMetadata[learningTopics[id].route].path;
}

export function clinicSetupPath(id: ClinicSetupTopic, user: CurrentUser | null, business: number) {
  if (user?.capabilities?.[String(business)]?.profile?.key !== "dentistry") return undefined;
  return hasPermission(user, business, clinicSetupResources[id], "update") ? learningTopicPath(id) : undefined;
}

export function canUseLearningTopic(id: LearningTopic, user: CurrentUser | null, business: number) {
  if (id === "assistant") return false;
  if (id === "payments") return canPracticePayment(user, business);
  if (id === "shifts" || ((id === "team" || id === "services" || id === "hours")
      && user?.capabilities?.[String(business)]?.profile?.key === "dentistry")) {
    return Boolean(clinicSetupPath(id, user, business));
  }
  const rule = merchantRoutePermission(learningTopics[id].route);
  if (id === "agents") return hasPermission(user, business, "ai_automation", "view");
  if (id === "documents" && !user?.capabilities?.[String(business)]?.modules?.medical_records) return false;
  return (!rule.resource || hasPermission(user, business, rule.resource, rule.permissionAction))
    && (id !== "booking" || hasPermission(user, business, "appointments", "create"));
}

const terms: Array<[LearningTopic, RegExp]> = [
  ["payments", /(?:добав|зарегистр|внести|приня|провест|потренир).*(?:оплат|платеж)|төлем.*(?:тірке|қосу|жаттығ)|(?:record|add|practice).*payment/u],
  ["analytics", /финансов|аналитик|сводк[аиу] руководител|қаржылық|талдама|analytics|finance|management summary/u],
  ["automations", /автоматизаци|автоматтандыру|automation/u],
  ["booking", /(?:созд|записа|добав).*(?:прием|запис)|(?:қабылдау).*(?:жаса|жаз|қосу)|(?:book|create).*(?:appointment|visit)/u],
  ["patients", /пациент|клиент|patient|client/u],
  ["hours", /часы|график|кесте|жұмыс уақыт|working hours|schedule settings/u],
  ["team", /приглас|сотрудник|назнач.*роль|рөл|қызметкер|invite|assign.*role/u],
  ["documents", /документ|057|058|құжат|document/u],
  ["inbox", /inbox|обращени|сообщени|хабарлама/u],
  ["agents", /агент|agent/u],
  ["tasks", /задач|напоминан|тапсырма|еске сал|task|reminder/u],
  ["calendar", /календар|расписан|күнтізбе|calendar/u],
  ["services", /услуг|қызмет|service/u],
];

export function formyHelpTopic(text: string, dentalBooking = false, dentalSetup = false): LearningTopic | undefined {
  const normalized = normalizeFormyName(text);
  if (/^төлем\p{L}* қалай (?:тірке|қосу|қоса|жаттығ)/u.test(normalized)) return "payments";
  if (!/^(?:как |где |қайда |қалай |how |where )|(?:қалай|қайда)[?.! ]*$/u.test(normalized)) return undefined;
  if (dentalBooking && /(?:записа\p{L}* пациента|book (?:an appointment (?:for|with) )?(?:a )?patient|пациентті қабылдауға жаз)/u.test(normalized)) return "booking";
  if (dentalBooking && /(?:отчет по (?:приемам|записям)|appointment report|қабылдаулар бойынша есеп)/u.test(normalized)) return "calendar";
  if (dentalSetup && /(?:смен\p{L}*|shift|ауысым)/u.test(normalized)) return "shifts";
  return terms.find(([, matcher]) => matcher.test(normalized))?.[0];
}
