import { appointmentsApi } from "../../api/appointments";
import { clientsApi } from "../../api/clients";
import { resolveClientClinicalScope } from "../../api/clientMedicalSummary";
import { inboxApi } from "../../api/inbox";
import { normalizeAppError } from "../../api/appError";
import { stockApi } from "../../api/stock";
import { merchantRoutePermission, routeMetadata, type MerchantRouteId } from "../../app/routeMetadata";
import type { Id } from "../../types";
import { patientSectionPath } from "../clients/patientSections";
import { formyCommand, normalizeFormyName } from "./navigationCommand";
import type { voiceCardContext } from "./context";

type BusinessSection = "staff" | "branches" | "company" | "shifts" | "stock";
const patientSections = { "медкарту": "medical", "медицинскую карту": "medical", "визиты": "visits", "приемы": "visits",
  "оплаты": "payments", "документы": "files", "данные": "administration" } as const;
type PatientSection = typeof patientSections[keyof typeof patientSections];
export type FormyNavigation = { destination: MerchantRouteId; id?: Id; current?: boolean; form?: "new" | "edit";
  query?: string; section?: BusinessSection; patientSection?: PatientSection };

const pageAliases: Partial<Record<MerchantRouteId, readonly string[]>> = {
  dashboard: ["главную", "главную страницу", "дашборд", "dashboard", "home"],
  appointments: ["приемы", "записи", "список приемов", "список записей", "appointments"],
  calendar: ["календарь", "расписание", "calendar", "schedule"],
  clients: ["пациентов", "клиентов", "карточки пациентов", "список пациентов", "список клиентов", "patients", "clients"],
  conversations: ["сообщение", "сообщения", "входящие", "инбокс", "диалоги", "inbox", "messages", "хабарламалар"],
  tasks: ["задачи", "список задач", "tasks"],
  leads: ["лиды", "заявки", "leads"], deals: ["сделки", "воронку сделок", "deals"],
  payments: ["платежи", "оплаты", "payments"], documents: ["документы", "documents"],
  outreach: ["рассылки", "outreach"], aiAgents: ["ии-агентов", "ии агентов", "ии-агенты", "ии агенты", "ai agents"],
  bots: ["ботов", "bots"], automations: ["автоматизации", "automations"], integrations: ["интеграции", "integrations"],
  business: ["управление", "управление бизнесом", "business settings"], services: ["услуги", "каталог услуг", "services"],
  resources: ["ресурсы", "помещения", "кабинеты", "resources"], workingHours: ["график работы", "часы работы", "working hours"],
  analytics: ["аналитику", "analytics"], timeline: ["историю", "журнал событий", "activity log"],
  settings: ["настройки", "settings"], account: ["аккаунт", "мой профиль", "профиль", "account"],
  support: ["поддержку", "обращения в поддержку", "support"],
};
const newForms: ReadonlyArray<{ destination: MerchantRouteId; names: RegExp; query: string }> = [
  { destination: "appointments", names: /^(?:приема|записи|прием|запись)(?: в (?:календаре|расписании))?$/u, query: "create=1" },
  { destination: "clients", names: /^(?:карточки )?(?:пациента|клиента)$/u, query: "create=1" },
  { destination: "tasks", names: /^(?:задачи|задачу|напоминания)$/u, query: "create=1" },
  { destination: "support", names: /^обращения в поддержку$/u, query: "new=1" },
];

export function formyCommandText(message: string) {
  return message.trim()
    .replace(/^(?:(?:привет|здравствуй(?:те)?|добрый (?:день|вечер)|доброе утро)[,!.\s]+)?(?:formy|форми)[,:!\s]+/iu, "")
    .replace(/^пожалуйста[,\s]+/iu, "")
    .replace(/^(открой(?:те)?|покажи(?:те)?|перейди(?:те)?)[,\s]+пожалуйста[,\s]+/iu, "$1 ");
}

export function formyNavigation(message: string, translate: (key: string) => string): FormyNavigation | undefined {
  const text = normalizeFormyName(message).replace(/[.!?…]+$/u, "");
  if (formyCommand(text)?.kind === "patientVisits") return undefined;
  if (/^(?:открой(?:те)?|покажи(?:те)?) (?:вкладку|раздел) (?:приемов|записей|визитов) (?:этого )?пациента$/u.test(text)) {
    return { destination: "clients", patientSection: "visits", current: true };
  }
  if (/^осы пациенттің құжаттарын аш(?:ыңыз)?$/u.test(text)) return { destination: "clients", patientSection: "files", current: true };
  if (/^осы пациенттің (?:қабылдауларын|визиттерін) аш(?:ыңыз)?$/u.test(text)) {
    return { destination: "clients", patientSection: "visits", current: true };
  }
  if (/^хабарламаларды аш(?:ыңыз)?$/u.test(text)) return { destination: "conversations" };
  const page = /^(?:открой(?:те)?|покажи(?:те)?|перейди(?:те)? (?:в|на)|open(?: the)?) (?:(?:вкладку|раздел|страницу) )?(.+)$/u.exec(text)?.[1];
  if (!page) return undefined;
  const tabs: ReadonlyArray<{ names: readonly string[]; section: BusinessSection }> = [
    { names: ["команду", "сотрудников", "специалистов"], section: "staff" },
    { names: ["филиалы", "список филиалов"], section: "branches" },
    { names: ["профиль компании", "данные компании"], section: "company" },
    { names: ["смены", "график смен"], section: "shifts" },
    { names: ["остатки", "склад", "складские остатки", "қалдықтар", "stock", "inventory"], section: "stock" },
  ];
  const subpage = tabs.find(tab => tab.names.includes(page));
  if (subpage) return { destination: "business", section: subpage.section };
  const patientTab = /^(медкарту|медицинскую карту|визиты|приемы|оплаты|документы|данные) (?:этого )?пациента(?:\s*(?:№|#)?\s*([1-9]\d*))?$/u.exec(page);
  if (patientTab && (!patientTab[2] || Number.isSafeInteger(Number(patientTab[2])))) {
    const section = patientSections[patientTab[1] as keyof typeof patientSections];
    return { destination: "clients", patientSection: section, id: patientTab[2] ? Number(patientTab[2]) : undefined, current: !patientTab[2] };
  }
  const editVisit = /^(?:(?:форму|окно|модалку) )?редактирования (?:приема|записи)(?:\s*(?:№|#)?\s*([1-9]\d*))?$/u.exec(page);
  if (editVisit && (!editVisit[1] || Number.isSafeInteger(Number(editVisit[1])))) {
    return { destination: "appointments", form: "edit", id: editVisit[1] ? Number(editVisit[1]) : undefined, current: !editVisit[1] };
  }
  const form = /^(?:форму|окно|модалку|модальное окно) (?:(?:создания|добавления|нового|новой) )+(.+)$/u.exec(page)?.[1];
  if (form) {
    const match = newForms.find(item => item.names.test(form));
    return match ? { destination: match.destination, form: "new", query: match.query } : undefined;
  }
  if (/^(?:открой(?:те)?|покажи(?:те)?) (?:карточку (?:этого )?(?:пациента|клиента)|этого (?:пациента|клиента))$/u.test(text)) {
    return { destination: "clients", current: true };
  }
  if (/^(?:открой(?:те)?|покажи(?:те)?) (?:карточку (?:приема|записи)|этот прием|эту запись|прием|запись)$/u.test(text)) {
    return { destination: "appointments", current: true };
  }
  const object = /^(?:открой(?:те)?|покажи(?:те)?) (?:карточку )?(диалог|переписку|прием|приема|запись|записи|пациента|клиента)\s*(?:№|#)?\s*([1-9]\d*)$/u.exec(text);
  if (object && Number.isSafeInteger(Number(object[2]))) {
    const destination = ["диалог", "переписку"].includes(object[1]) ? "conversations"
      : ["пациента", "клиента"].includes(object[1]) ? "clients" : "appointments";
    return { destination, id: Number(object[2]) };
  }
  const id = (Object.keys(pageAliases) as MerchantRouteId[]).find(route => pageAliases[route]?.includes(page));
  if (id) return { destination: id };
  const named = (Object.keys(routeMetadata) as MerchantRouteId[]).filter(route => normalizeFormyName(translate(routeMetadata[route].label)) === page);
  return named.length === 1 ? { destination: named[0] } : undefined;
}

export async function openFormyDestination(command: FormyNavigation, input: {
  business: Id; context?: ReturnType<typeof voiceCardContext>;
  patientAccess?: { records: boolean; print: boolean; issue: boolean }; medical?: boolean;
  allowed: (resource: string, action?: string) => boolean;
  patientPath: (path: string) => string;
  signal: AbortSignal;
}): Promise<{ path: string } | { message: "denied" | "patientContext" | "visitContext" }> {
  const { destination } = command;
  const denied = { message: "denied" } as const;
  if (command.section === "stock") {
    try {
      await stockApi.context(input.business, input.signal);
    } catch (error) {
      if (normalizeAppError(error).category === "permission") return denied;
      throw error;
    }
    return { path: routeMetadata.business.path + "/stock" };
  }
  const permission = merchantRoutePermission(destination);
  const resource = command.section === "shifts" ? "clinic_schedule" : destination === "aiAgents" || destination === "bots" ? "ai_automation"
    : destination === "automations" ? "automations" : permission.resource;
  if (resource && !input.allowed(resource, permission.permissionAction || "view")) return denied;
  if (command.form === "new" && resource && !input.allowed(resource, "create")) return denied;
  if (command.form === "edit" && resource && !input.allowed(resource, "update")) return denied;
  if (command.patientSection === "payments" && !input.allowed("payments", "view")) return denied;
  if (command.patientSection === "visits" && !input.allowed("appointments", "view")) return denied;
  const base = command.section ? `${routeMetadata.business.path}/${command.section}` : routeMetadata[destination].path;
  const id = command.current && input.context?.entity === resource ? input.context?.id : command.id;
  if (command.current && !id) return { message: destination === "clients" ? "patientContext" : "visitContext" } as const;
  if (!id) {
    const path = destination === "clients" ? input.patientPath(base) : base;
    return { path: command.query ? `${path}?${command.query}` : path };
  }
  if (destination !== "clients" && destination !== "appointments" && destination !== "conversations") return denied;
  const record = destination === "clients" ? await clientsApi.get(id)
    : destination === "appointments" ? await appointmentsApi.get(id) : await inboxApi.getConversation(id);
  if (record.business !== input.business || record.is_archived) return denied;
  if (command.patientSection === "medical" && !(await resolveClientClinicalScope(input.business, id, input.signal))) return denied;
  const path = `${base}/${id}`;
  if (destination !== "clients") return { path: command.form === "edit" ? `${path}?form=edit` : path };
  const patient = input.patientPath(path);
  if (!command.patientSection) return { path: patient };
  if (command.patientSection === "files" && patient.startsWith("/app/patients/")) {
    const access = input.patientAccess;
    const printOnly = !access?.records && (access?.issue || access?.print);
    if (!input.medical || (!printOnly && (!access?.records || !input.allowed("medical_documents", "view")
        || !await resolveClientClinicalScope(input.business, id, input.signal)))) return denied;
  }
  const tab = { medical: "clinical", visits: "appointments", files: "files", payments: "payments", administration: "overview" }[command.patientSection];
  return { path: patient.startsWith("/app/patients/") ? patientSectionPath(patient, command.patientSection) : `${patient}?tab=${tab}` };
}
