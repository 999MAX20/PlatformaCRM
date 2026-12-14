"""Localized deterministic workflow messages; facts come from domain results."""
COPY = {
    "voice_unavailable": ("Сейчас не могу обработать этот запрос. Попробуйте уточнить его или откройте нужный раздел CRM.",
                          "Қазір бұл сұрауды өңдей алмаймын. Сұрауды нақтылаңыз немесе CRM бөлімін ашыңыз.",
                          "I can’t process this request right now. Try rephrasing it or open the relevant CRM section."),
    "records_not_found": ("По этому запросу доступные записи не найдены. Уточните название или номер записи.", "Бұл сұрау бойынша қолжетімді жазбалар табылмады. Жазбаның атауын немесе нөмірін нақтылаңыз.", "No accessible records match this request. Clarify the record name or ID."),
    "duplicate_creation": ("Для разных новых записей получились одинаковые поля. Уточните отличия или отправьте команды отдельно.", "Әртүрлі жаңа жазбалардың өрістері бірдей болып шықты. Айырмашылықтарын нақтылаңыз немесе пәрмендерді бөлек жіберіңіз.", "Different new records have identical proposed fields. Clarify their differences or send the commands separately."),
    "sources_unavailable": ("Для этого запроса нет доступных источников данных. Проверьте права доступа и источники в настройках агента.", "Бұл сұрау үшін қолжетімді дереккөздер жоқ. Қол жеткізу құқықтары мен агент баптауларындағы дереккөздерді тексеріңіз.", "No data sources are available for this request. Check your access permissions and the agent's source settings."),
    "greeting": ("Привет! Чем помочь в CRM?", "Сәлем! CRM бойынша қалай көмектесе аламын?", "Hi! How can I help with the CRM?"),
    "voice_help": ("Я Formy, помощник по работе с CRM. Могу помочь найти запись, проверить расписание или подготовить задачу.", "Мен Formy, CRM көмекшісімін. Жазбаны табуға, кестені тексеруге немесе тапсырма дайындауға көмектесе аламын.", "I'm Formy, your CRM assistant. I can help find an appointment, check the schedule, or draft a task."),
    "analytics_read_only": ("В аналитике доступны вопросы и отчёты. Для изменения записей откройте «Работа с CRM».", "Аналитикада сұрақтар мен есептер қолжетімді. Жазбаларды өзгерту үшін «CRM-мен жұмыс» бөлімін ашыңыз.", "Analytics supports questions and reports. Open Work with CRM to change records."),
    "review": ("Проверьте предложенные действия и подтвердите выполнение.", "Ұсынылған әрекеттерді тексеріп, орындалуын растаңыз.", "Review the proposed actions and confirm execution."),
    "completed": ("Действия выполнены. Результаты показаны ниже.", "Әрекеттер орындалды. Нәтижелер төменде көрсетілген.", "The actions are complete. Results are shown below."),
    "client_created": ("Клиент создан.", "Клиент құрылды.", "Client created."),
    "visits_created": ("Создано записей: {count}.", "Құрылған жазбалар саны: {count}.", "Appointments created: {count}."),
    "cancelled": ("Ожидающие действия отменены. Уже выполненные изменения сохранены.", "Күтілген әрекеттер тоқтатылды. Орындалған өзгерістер сақталды.", "Pending actions were cancelled. Already completed changes were preserved."),
    "no_data": ("За выбранный период нет доступных данных для ответа.", "Таңдалған кезең бойынша жауап беруге қолжетімді деректер жоқ.", "No data is available for an answer for the selected period."),
    "choose_record": ("Уточните, какую запись нужно изменить: {choices}", "Қай жазбаны өзгерту қажет екенін нақтылаңыз: {choices}", "Clarify which record to change: {choices}"),
    "record_missing": ("Не удалось однозначно найти запись. Уточните её название или номер.", "Жазба бірмәнді табылмады. Оның атауын немесе нөмірін нақтылаңыз.", "The record could not be identified uniquely. Clarify its name or ID."),
    "formy_record_missing": ("Уточните название задачи или имя пациента и время приёма.", "Тапсырманың атауын немесе пациенттің аты-жөні мен қабылдау уақытын нақтылаңыз.", "Give the task name, or the patient's name and appointment time."),
    "formy_deadline_missing": ("Укажите новый срок задачи или скажите, что срок нужно убрать.", "Тапсырманың жаңа мерзімін айтыңыз немесе мерзімді алып тастауды сұраңыз.", "Give the new task deadline or ask to clear it."),
    "formy_move_missing": ("Укажите новую дату и время приёма.", "Қабылдаудың жаңа күні мен уақытын көрсетіңіз.", "Give the new appointment date and time."),
    "period": ("Уточните начало и конец периода для анализа.", "Талдау кезеңінің басталу және аяқталу күндерін нақтылаңыз.", "Specify the start and end dates for the analysis."),
    "details": ("Уточните данные для действия.", "Әрекет үшін деректерді нақтылаңыз.", "Clarify the details needed for the action."),
    "partial": ("Часть действий выполнена. Для оставшихся требуется уточнение или новое подтверждение.", "Әрекеттердің бір бөлігі орындалды. Қалғандары үшін нақтылау немесе жаңа растау қажет.", "Some actions are complete. The remaining actions need clarification or new confirmation."),
}


def conversation_text(key, language="ru", **values):
    return COPY[key][{"ru": 0, "kk": 1, "en": 2}.get(language, 0)].format(**values)
