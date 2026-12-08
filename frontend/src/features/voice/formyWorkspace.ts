export function formyWorkspacePath(conversation?: string) {
  return "/app/voice/history" + (conversation ? `?conversation=${encodeURIComponent(conversation)}` : "");
}

export const formyWorkspaceCopy = {
  ru: {
    open: "Открыть чат Formy", textChat: "Текстовый чат", minimize: "Свернуть чат", expand: "Развернуть панель",
    opened: "Открыл страницу в CRM", calendar: "Открыл календарь", patient: "Открыл карточку пациента",
    choose: "Выберите пациента",
  },
  kk: {
    open: "Formy чатын ашу", textChat: "Мәтіндік чат", minimize: "Чатты жию", expand: "Панельді жаю",
    opened: "CRM беті ашылды", calendar: "Күнтізбе ашылды", patient: "Пациент картасы ашылды",
    choose: "Пациентті таңдаңыз",
  },
  en: {
    open: "Open Formy chat", textChat: "Text chat", minimize: "Minimize chat", expand: "Expand panel",
    opened: "Opened the CRM page", calendar: "Opened the calendar", patient: "Opened the patient card",
    choose: "Choose a patient",
  },
} as const;
