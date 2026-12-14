import type { Language } from "../../lib/i18n";

const directors: Record<Language, string> = { ru: "Директор", kk: "Директор", en: "Director" };
const administrators: Record<Language, string> = { ru: "Администратор", kk: "Әкімші", en: "Administrator" };
const receptionWorkspace: Record<Language, string> = {
  ru: "Рабочее место администратора", kk: "Әкімшінің жұмыс орны", en: "Administrator workspace",
};

const byLocale = {
  ru: {
    "permissions.forbidden": "Нет разрешения на {action} в разделе «{resource}». Попросите директора проверить ваши права в разделе «Сотрудники».",
    "routeError.forbidden": "Попросите директора проверить ваши права в разделе «Сотрудники».",
    "branches.ownerAccessFixed": "Директор сохраняет доступ ко всем филиалам.",
    "teamAccess.disableText": "Отключить доступ сотрудника {name} к клинике? История, задачи и приёмы сохранятся. Если нужно, директор переназначит работу вручную.",
    "medical.reception.duty": "Дежурные администраторы",
    "medical.reception.state.pending": "В работе у администратора",
    "medical.roles.kind.head": "Врач с полномочиями медруководителя",
    "notification.card.reception-new.title": "Новая заявка администратору",
    "settings.securityHiddenText": "Журнал доступен директору и сотрудникам с правом просмотра журнала действий.",
  },
  kk: {
    "permissions.forbidden": "«{resource}» бөлімінде {action} рұқсатыңыз жоқ. Директордан «Қызметкерлер» бөліміндегі құқықтарыңызды тексеруді сұраңыз.",
    "routeError.forbidden": "Директордан «Қызметкерлер» бөліміндегі құқықтарыңызды тексеруді сұраңыз.",
    "branches.ownerAccessFixed": "Директордың барлық филиалдарға қолжетімділігі сақталады.",
    "teamAccess.disableText": "{name} қызметкерінің клиникаға кіруін өшіресіз бе? Тарихы, тапсырмалары және қабылдаулары сақталады. Қажет болса, директор жұмысты қолмен қайта тағайындайды.",
    "medical.reception.duty": "Кезекші әкімшілер",
    "medical.reception.state.pending": "Әкімші өңдеуде",
    "medical.roles.kind.head": "Медициналық басшы өкілеттігі бар дәрігер",
    "notification.card.reception-new.title": "Әкімшіге жаңа өтінім",
    "settings.securityHiddenText": "Журнал директорға және әрекеттер журналын көру құқығы бар қызметкерлерге қолжетімді.",
  },
  en: {
    "permissions.forbidden": "You don’t have permission to {action} “{resource}”. Ask the clinic director to check your permissions under Employees.",
    "routeError.forbidden": "Ask the clinic director to check your permissions under Employees.",
    "branches.ownerAccessFixed": "The director keeps access to all branches.",
    "teamAccess.disableText": "Disable clinic access for {name}? History, tasks and appointments are kept. The director can reassign work manually if needed.",
    "medical.reception.duty": "Administrators on duty",
    "medical.reception.state.pending": "An administrator is handling the request",
    "medical.roles.kind.head": "Doctor with clinical lead permissions",
    "notification.card.reception-new.title": "New request for the administrator",
    "settings.securityHiddenText": "The director and employees with audit log access can view the log.",
  },
} satisfies Record<Language, Record<string, string>>;

const clinicianNamespaces = new Set([
  "appointment", "appointments", "branches", "business", "calendar", "employeeAccess",
  "googleCalendar", "management", "medical", "records", "resources", "services", "taskWorkspace", "workingHours",
]);
const clinicianKeys = new Set([
  "analyticsWorkspace.method.recordCompletionText", "search.placeholder.calendar",
  "settings.dentalAccess.help.settings", "settings.outreachSetup.specialist", "settings.outreachSetup.specialistSource",
  "settings.appointmentMessages.scenario.reminder.text", "settings.operations.orderStep2",
  "aiAgents.functions.bookingText", "voice.learn.body.booking",
]);
const directorNamespaces = new Set(["aiAgents", "aiScenario", "analytics", "dashboard", "integrations"]);
const directorKeys = new Set([
  "branches.grantOutsideScope", "fallback.permission.guidance", "medical.booking.draft.templateAccess",
  "mfa.accountText", "resources.readOnlyText", "settings.dataToolsText", "settings.employeeMatrix.ownerAccess",
  "settings.manualSaleText", "settings.redesign.ownerAccess", "settings.securityText",
  "sidebar.roleSurface.owner.title", "sidebar.roleSurface.staff.text",
]);
const directorRu: Record<string, string> = {
  владелец: "директор", владельца: "директора", владельцу: "директору", владельцем: "директором",
  владельце: "директоре", владельцы: "директора", владельцев: "директоров",
};
const directorKk: Record<string, string> = {
  иесі: "директор", иесін: "директорды", иесіне: "директорға", иесінің: "директордың",
  иесінен: "директордан", иесімен: "директормен", иелері: "директорлар", иелер: "директорлар",
};
const doctorRu: Record<string, string> = {
  специалист: "врач", специалиста: "врача", специалисту: "врачу", специалистом: "врачом",
  специалисте: "враче", специалисты: "врачи", специалистов: "врачей",
  специалистам: "врачам", специалистами: "врачами", специалистах: "врачах",
};
const doctorKk: Record<string, string> = {
  маман: "дәрігер", маманы: "дәрігері", маманын: "дәрігерін", маманынан: "дәрігерінен",
  маманға: "дәрігерге", маманда: "дәрігерде", маманды: "дәрігерді", маманнан: "дәрігерден",
  маманның: "дәрігердің", маманмен: "дәрігермен", мамандар: "дәрігерлер",
  мамандарды: "дәрігерлерді", мамандарға: "дәрігерлерге", мамандардың: "дәрігерлердің",
  мамандарын: "дәрігерлерін", мамандарымен: "дәрігерлерімен",
};
const receptionRu: Record<string, string> = {
  "на ресепшен": "к администратору", "на ресепшн": "администратору",
  "через ресепшн": "через администратора", "ресепшену": "администратору",
  "ресепшну": "администратору", "ресепшен": "администратора", "ресепшн": "администратор",
};
const receptionKk: Record<string, string> = {
  ресепшн: "әкімші", ресепшнге: "әкімшіге", ресепшенге: "әкімшіге",
  "тіркеу бөліміне": "әкімшіге", "тіркеу бөлімінен": "әкімшіден",
};

function preserveCapital(word: string, replacement: string) {
  return word[0] === word[0].toUpperCase() ? replacement[0].toUpperCase() + replacement.slice(1) : replacement;
}

// Runs on translation templates, before names, messages and other data are interpolated.
export function dentalStaffTemplate(key: string, template: string, language: Language): string {
  if (key === "settings.role.owner" || key === "header.role") return directors[language];
  if (key === "medical.roles.kind.reception" || key === "notification.category.reception") return administrators[language];
  if (key === "medical.reception.workspace") return receptionWorkspace[language];
  const override = (byLocale[language] as Record<string, string>)[key];
  if (override) return override;

  const namespace = key.split(".")[0];
  const clinician = clinicianNamespaces.has(namespace) || clinicianKeys.has(key);
  const director = directorNamespaces.has(namespace) || directorKeys.has(key);
  const reception = key.startsWith("medical.");
  if (!clinician && !director && !reception) return template;

  return template.split(/(\{[^}]+\})/g).map(part => {
    if (part.startsWith("{")) return part;
    if (language === "ru") {
      if (director) part = part.replace(/(?<!\p{L})владел\p{L}*(?!\p{L})/giu,
        word => preserveCapital(word, directorRu[word.toLowerCase()] || word));
      if (reception) part = part.replace(/(?<!\p{L})(?:(?:на |через )?ресепш(?:ен|н)у?)(?!\p{L})/giu,
        word => preserveCapital(word, receptionRu[word.toLowerCase()] || word));
      return clinician ? part.replace(/(?<!\p{L})специалист\p{L}*(?!\p{L})/giu,
        word => preserveCapital(word, doctorRu[word.toLowerCase()] || word)) : part;
    }
    if (language === "kk") {
      if (director) part = part.replace(/(?<!\p{L})ие\p{L}*(?!\p{L})/giu,
        word => preserveCapital(word, directorKk[word.toLowerCase()] || word));
      if (reception) part = part.replace(/(?<!\p{L})(?:ресепш\p{L}*|тіркеу бөліміне|тіркеу бөлімінен)(?!\p{L})/giu,
        word => preserveCapital(word, receptionKk[word.toLowerCase()] || word));
      return clinician ? part.replace(/(?<!\p{L})маман\p{L}*(?!\p{L})/giu,
        word => preserveCapital(word, doctorKk[word.toLowerCase()] || word)) : part;
    }
    if (director) part = part.replace(/\b(?:business )?owners?\b/gi,
      word => preserveCapital(word, word.toLowerCase().endsWith("s") ? "directors" : "director"));
    if (reception) {
      part = part.replace(/\breception requests\b/gi, word => preserveCapital(word, "requests for administrators"))
        .replace(/\breception\b/gi, word => preserveCapital(word, "the administrator"));
    }
    return clinician ? part.replace(/\bspecialists?\b/gi,
      word => preserveCapital(word, word.toLowerCase().endsWith("s") ? "doctors" : "doctor")) : part;
  }).join("");
}
