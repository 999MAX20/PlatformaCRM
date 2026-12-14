const commands = {
  previsit: ["покажи предвизитную сводку", "предвизитная сводка", "покажи сводку перед приемом", "сводка перед приемом",
    "қабылдау алдындағы қорытындыны көрсетіңіз", "show the pre-visit summary", "pre-visit summary"],
  createTask: ["создай задачу", "создайте задачу", "тапсырма қосыңыз", "create a task"],
  createReminder: ["создай напоминание", "создайте напоминание", "еске салғыш жасаңыз", "create a reminder"],
  editTask: ["измени эту задачу", "измени срок этой задачи", "осы тапсырманы өзгертіңіз", "edit this task"],
  completeTask: ["заверши эту задачу", "осы тапсырманы аяқтаңыз", "complete this task"],
  cancelTask: ["отмени эту задачу", "осы тапсырманы болдырмаңыз", "cancel this task"],
  todayTasks: ["покажи мои задачи на сегодня", "покажи задачи на сегодня", "покажи мои tasks на сегодня",
    "бүгінгі тапсырмаларымды көрсет", "бүгінгі тапсырмаларымды көрсетіңіз", "show my tasks for today"],
  overdueTasks: ["покажи мои просроченные задачи", "покажи просроченные задачи", "мерзімі өткен тапсырмаларымды көрсетіңіз", "show my overdue tasks"],
  reassignTask: ["переназначь эту задачу", "передай эту задачу сотруднику", "осы тапсырманы қайта тағайындаңыз", "reassign this task"],
  issuedTasks: ["покажи поручения от меня", "что с моими поручениями команде", "мен берген тапсырмаларды көрсетіңіз", "show the tasks i assigned"],
  assignedTasks: ["покажи поручения мне", "покажи назначенные мне поручения", "маған тағайындалған тапсырмаларды көрсетіңіз", "show the tasks assigned to me"],
  operationsBrief: ["покажи сводку руководителя", "сводка руководителя", "басшыға арналған қорытындыны көрсетіңіз", "show management summary"],
  teamWorkload: ["покажи нагрузку команды", "нагрузка команды", "команда жүктемесін көрсетіңіз", "show team workload"],
  dealsWithoutNextAction: ["покажи сделки без следующего шага", "сделки без следующего шага", "келесі қадамы жоқ мәмілелерді көрсетіңіз", "show deals without a next action"],
  financeBrief: ["покажи финансовую сводку", "сводка по оплатам и возвратам", "қаржылық қорытындыны көрсетіңіз", "show the financial summary"],
  profitSummary: ["покажи прибыль", "какая прибыль", "прибыль за этот месяц",
    "пайданы көрсетіңіз", "show profit", "what is the profit"],
  stockQuality: ["проверь заполненность склада", "каких реквизитов не хватает на складе",
    "қойма деректерінің толтырылуын тексеріңіз", "check stock data completeness"],
  personalKpi: ["покажи мой kpi", "мой kpi", "покажи мой kpi по оказанным услугам",
    "менің kpi көрсеткішімді көрсетіңіз", "show my kpi"],
  personalKpiAllocated: ["покажи мой kpi по зачтенным оплатам", "мой kpi по зачетам",
    "есепке алынған төлемдер бойынша менің kpi көрсеткішімді көрсетіңіз", "show my kpi from applied payments"],
  supportStatus: ["покажи обращения в поддержку", "қолдау қызметіне өтініштерді көрсетіңіз", "show support cases"],
  supportCreate: ["открой новое обращение в поддержку", "подготовь обращение в поддержку", "қолдауға жаңа өтініш ашыңыз", "open a new support case"],
  leadsList: ["покажи лиды", "покажи список лидов", "лидтер тізімін көрсетіңіз", "show leads"],
  dealsList: ["покажи открытые сделки", "ашық мәмілелерді көрсетіңіз", "show open deals"],
  automationWorkspace: ["открой автоматизации", "автоматтандыруды ашыңыз", "open automations"],
  calendar: ["открой календарь", "открой календарь crm", "откройте календарь", "откройте календарь crm",
    "күнтізбені аш", "күнтізбені ашыңыз", "crm күнтізбесін аш", "crm күнтізбесін ашыңыз",
    "open calendar", "open the calendar", "open crm calendar", "open the crm calendar"],
  team: ["открой команду", "открой сотрудников", "қызметкерлерді аш", "open team settings"],
  services: ["открой услуги", "открой настройки услуг", "қызметтерді аш", "open service settings"],
  hours: ["открой часы работы", "жұмыс уақытын аш", "open opening hours"],
  shifts: ["открой смены", "открой график смен", "ауысымдарды аш", "open shift settings"],
  today: ["покажи записи на сегодня", "покажи приемы на сегодня", "покажи расписание на сегодня",
    "бүгінгі жазбаларды көрсет", "бүгінгі жазбаларды көрсетіңіз", "бүгінгі қабылдауларды көрсетіңіз", "show today's appointments"],
  myTodayVisits: ["покажи мои приемы на сегодня", "бүгінгі қабылдауларымды көрсетіңіз", "show my appointments for today"],
  lastCompletedVisit: ["открой мой последний завершенный прием", "соңғы аяқталған қабылдауымды ашыңыз", "open my last completed appointment"],
  openWaitlist: ["открой лист ожидания", "күту тізімін ашыңыз", "open the waitlist"],
  patients: ["открой список пациентов", "открой пациентов", "открой список клиентов",
    "пациенттер тізімін ашыңыз", "пациенттер тізімін аш", "open the patient list"],
  createPatient: ["создай пациента", "создайте пациента", "создай клиента", "создайте клиента",
    "пациентті жаса", "пациентті жасаңыз", "жаңа пациент қос", "жаңа пациент қосыңыз",
    "create patient", "create a patient", "create a client"],
  medical: ["открой медкарту этого пациента", "открой медицинскую карту этого пациента",
    "осы пациенттің медициналық картасын ашыңыз", "осы пациенттің медициналық картасын аш", "open this patient's medical record"],
  patientVisits: ["покажи приемы этого пациента", "покажи записи этого пациента", "покажи визиты этого пациента",
    "покажи приемы пациента", "покажи визиты пациента", "покажите приемы этого пациента", "покажите визиты этого пациента",
    "осы пациенттің қабылдауларын көрсетіңіз", "осы пациенттің қабылдауларын көрсет", "show this patient's appointments"],
  createVisit: ["создай прием", "создай запись", "создайте прием", "создайте запись",
    "қабылдау жаса", "қабылдау жасаңыз", "жаңа қабылдау жасаңыз", "create appointment", "create an appointment"],
  closestVisit: ["открой ближайший прием этого пациента", "открой ближайшую запись этого пациента",
    "осы пациенттің ең жақын қабылдауын ашыңыз", "осы пациенттің ең жақын қабылдауын аш", "open this patient's next appointment"],
  editVisit: ["измени этот прием", "измени эту запись", "редактируй этот прием",
    "осы қабылдауды өзгертіңіз", "осы қабылдауды өзгерт", "edit this appointment"],
  moveVisit: ["перенеси этот прием", "перенеси эту запись",
    "осы қабылдауды ауыстырыңыз", "осы қабылдауды ауыстыр", "reschedule this appointment"],
} as const;

const clinicalCommands = {
  encounter: ["открой осмотр", "осы қабылдаудың тексеруін ашыңыз", "open the examination"],
  completion: ["что мешает завершить этот прием", "проверь готовность этого приема", "осы қабылдауды аяқтауға не кедергі", "what blocks completion of this visit"],
  followUpStatus: ["что с поручением по этому приему", "покажи статус повторной записи", "осы қабылдаудың тапсырма күйін көрсетіңіз", "show the follow-up booking status"],
  receptionQueue: ["открой очередь повторной записи", "покажи поручения на повторную запись",
    "қайта жазу тапсырмаларын ашыңыз", "open the follow-up booking queue"],
  purchaseRequests: ["покажи мои заявки на закупку", "сатып алу өтінімдерімді көрсетіңіз", "show my purchase requests"],
  templateQueue: ["какие шаблоны ждут проверки", "покажи шаблоны на проверке", "қай үлгілер тексеруді күтеді", "show templates awaiting review"],
  documentRules: ["покажи правила оформления документов", "покажи правила медицинских документов", "құжаттарды ресімдеу ережелерін көрсетіңіз", "show the medical document rules"],
  assistantWorkflow: ["открой приемы ассистента", "ассистент қабылдауларын ашыңыз", "open assistant appointments"],
  form058: ["открой 058/у", "открой 058", "проверь готовность 058/у", "058/у нысанын ашыңыз", "open form 058", "check form 058 readiness"],
  saved058: ["открой сохраненную 058/у", "сақталған 058/у нысанын ашыңыз", "open the saved form 058"],
  form057: ["открой 057/у", "открой 057", "открой расчет 057/у", "рассчитай 057/у", "покажи 057/у",
    "057/у нысанын ашыңыз", "open form 057", "calculate form 057"],
} as const;

const preparationCommands = {
  today: ["покажи подготовку кабинетов", "подготовка кабинетов", "покажи подготовку кабинетов на сегодня", "подготовка кабинетов на сегодня",
    "кабинеттерді бүгінгі қабылдауларға дайындау", "кабинеттерді дайындау", "show room preparation", "show room preparation for today"],
  tomorrow: ["покажи подготовку кабинетов на завтра", "подготовка кабинетов на завтра",
    "кабинеттерді ертеңгі қабылдауларға дайындау", "show room preparation for tomorrow"],
} as const;

const headReviewCommands = ["какие документы ждут моей проверки", "покажи документы на моей проверке", "документы на проверку медруководителю",
  "қандай құжаттар менің тексеруімді күтуде", "маған тексеруге жіберілген құжаттарды көрсетіңіз", "show documents awaiting my review"];

const headGapsCommands = [
  "какие документы по приемам еще не оформлены или не подписаны",
  "какие документы по приемам не оформлены или не подписаны", "покажи неоформленные и неподписанные документы по приемам",
  "какие документы еще не оформлены или не подписаны", "покажи незавершенные документы по приемам",
  "қабылдаулар бойынша қандай құжаттар ресімделмеген немесе қол қойылмаған",
  "which visit documents are unfinished or unsigned", "show unfinished or unsigned visit documents",
];

export type ClinicalCommand = keyof typeof clinicalCommands | "form058Help" | "encounterHelp";
type Command = { kind: keyof typeof commands | Exclude<ClinicalCommand, "form057"> } |
  { kind: "form057"; periodText?: string } | { kind: "patient" | "bookPatient"; name: string } |
  { kind: "followUpRequest"; nextWeek: boolean } |
  { kind: "headDocumentQueue" | "headDocumentGaps" } |
  { kind: "assistantPreparation"; period: keyof typeof preparationCommands };

export function normalizeFormyName(message: string) {
  return message.normalize("NFC").trim().toLowerCase().replace(/ё/g, "е").replace(/\s+/gu, " ");
}

export function formyCommand(message: string, dental = false): Command | undefined {
  const original = message.normalize("NFC").trim().replace(/[.!?…]+$/u, "").replace(/\s+/gu, " ").trim();
  const text = normalizeFormyName(original);
  for (const [kind, phrases] of Object.entries(commands)) {
    if ((phrases as readonly string[]).includes(text)) return { kind: kind as keyof typeof commands };
  }
  if (dental) {
    const followUp = /^(?:поручи(?:те)? ресепшену записать этого пациента на повторный прием|передай(?:те)? повторный прием ресепшену)( на следующей неделе)?$/u.exec(text);
    if (followUp) return { kind: "followUpRequest", nextWeek: Boolean(followUp[1]) };
    if (["осы пациентті қайта қабылдауға жазуды ресепшенге тапсырыңыз", "ask reception to book a follow-up for this patient"].includes(text)) {
      return { kind: "followUpRequest", nextWeek: false };
    }
    if (headReviewCommands.includes(text)) return { kind: "headDocumentQueue" };
    if (headGapsCommands.includes(text)) return { kind: "headDocumentGaps" };
    for (const period of ["today", "tomorrow"] as const) {
      if ((preparationCommands[period] as readonly string[]).includes(text)) return { kind: "assistantPreparation", period };
    }
    const reportPeriod = /^(?:(?:открой(?:те)?|покажи(?:те)?|рассчитай(?:те)?|где посмотреть)(?: расчет)?|(?:open|show|calculate|where (?:can i )?(?:see|find))(?: the)?(?: form)?) 057(?:\/[уu])? (.+)$/u.exec(text)?.[1]
      ?? /^057(?:\/[уu])?(?: нысанын)? (.+) (?:аш(?:ыңыз)?|есепте(?:ңіз)?)$/u.exec(text)?.[1];
    if (reportPeriod) return { kind: "form057", periodText: reportPeriod };
    const kind = clinicalCommand(text);
    if (kind === "form057") return { kind };
    if (kind) return { kind };
  }
  const bookingName = /^(?:запиши(?:те)? пациента|book an appointment for) ([\p{L}\p{M}'’ -]+)$/iu.exec(original)?.[1]
    ?? /^([\p{L}\p{M}'’ -]+) деген пациентті қабылдауға жаз(?:ыңыз)?$/iu.exec(original)?.[1];
  if (bookingName && !/(?:^|\s)(?:этого|этой|осы|на|к|с|в|и|сегодня|завтра|at|on|with|and|today|tomorrow)(?:\s|$)/iu.test(bookingName)) {
    return { kind: "bookPatient", name: bookingName.trim() };
  }
  const name = /^(?:открой(?:те)? карточку (?:пациента|клиента)|найди(?:те)? (?:пациента|клиента)|open (?:the )?patient (?:card|record)(?: for)?)[:,]? ([\p{L}\p{M}'’ -]+)$/iu.exec(original)?.[1]
    ?? /^([\p{L}\p{M}'’ -]+?) (?:деген )?пациенттің картасын аш(?:ыңыз)?$/iu.exec(original)?.[1]
    ?? /^пациенттің картасын аш(?:ыңыз)?[:,]? ([\p{L}\p{M}'’ -]+)$/iu.exec(original)?.[1];
  if (name && !/(?:^|\s)(?:этого|этой|осы|и|and|және)(?:\s|$)/iu.test(name)) return { kind: "patient", name: name.trim() };
  return undefined;
}

function clinicalCommand(text: string): ClinicalCommand | undefined {
  for (const [kind, phrases] of Object.entries(clinicalCommands)) {
    if ((phrases as readonly string[]).includes(text)) return kind as keyof typeof clinicalCommands;
  }
  if (/^(?:готов[ао]? ли|чего не хватает|is (?:the )?form|what is missing).*?(?<!\d)058(?!\d)/u.test(text)) return "form058";
  if (/^(?:как |где |how |where )|(?:^|\s)(?:қалай|қайда)(?:\s|$)/u.test(text)) {
    if (/(?<!\d)058(?!\d)/u.test(text)) return "form058Help";
    if (/(?<!\d)057(?!\d)/u.test(text)) return "form057";
    if (/ассистент|көмекші|assistant/u.test(text) && /прием|документ|қабылдау|құжат|appointment|document/u.test(text)) return "assistantWorkflow";
    if (/одонтограмм|зубн\p{L}* формул|стоматологическ\p{L}* осмотр|(?:заполн|провес)\p{L}* осмотр|завершить прием|қабылдауды аяқта|odontogram|(?:complete|finish) (?:an?|the) (?:visit|examination)/u.test(text)) return "encounterHelp";
  }
  return undefined;
}

export function isOpenCalendarCommand(message: string): boolean {
  return formyCommand(message)?.kind === "calendar";
}
