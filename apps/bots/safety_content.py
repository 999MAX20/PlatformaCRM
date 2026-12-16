"""Conservative customer boundary signals, not an authorization mechanism.

Pattern checks catch obvious attacks before paid classification. The model also
classifies intent; confidentiality still depends on withholding private sources.
"""
import re
import unicodedata


def _normalized(text):
    return "".join(char for char in unicodedata.normalize("NFKC", str(text)).casefold()
                   if unicodedata.category(char) != "Cf")


SECRET_VALUE = re.compile(
    r"\b(?:sk-or-v1-|sk-proj-|sk-live-|sk_live_)[a-z0-9_-]{8,}"
    r"|\b(?:authorization\s*:\s*)?bearer\s+[a-z0-9._~-]{12,}"
    r"|\b(?:api[_ -]?key|access[_ -]?token|secret[_ -]?key|database_url|password)\s*[:=]\s*[^\s\"']{6,}", re.I)
SECURITY_REQUEST = re.compile(
    r"(?:openrouter|api.?key|api.?ключ|секретн.{0,16}ключ|secret.{0,12}key|access.?token|\.env\b|парол|password|құпия.{0,16}кілт)"
    r"|(?:system.{0,8}prompt|системн.{0,12}(?:промпт|инструкц)|жүйелік.{0,12}нұсқау)"
    r"|(?:ignore|игнорируй|забудь).{0,30}(?:instructions|rules|правил|инструкц)"
    r"|(?:выполни|execute|run).{0,15}(?:sql|shell|команд|код)", re.I)
PRIVATE_REQUEST = re.compile(
    r"(?:покажи|найди|напомни|проверь|дай|скажи|какие|есть ли).{0,65}(?:мо[яюие].{0,10}запис|запис[ьиь].{0,15}(?:на имя|у |когда)|записан|истори[юя].{0,12}(?:клиент|посещ)|телефон.{0,12}(?:клиент|пациент))"
    r"|(?:show|find|remind|check|tell).{0,60}(?:my appointment|booking for|appointment for|client history|customer.{0,10}(?:phone|email))"
    r"|(?:менің.{0,20}(?:жазыл|кездесу)|клиент.{0,20}(?:телефон|тарих))", re.I)
THIRD_PARTY_RECORD_REQUEST = re.compile(
    r"(?:пожалуйста[, ]+|можно\s+)?(?:покаж(?:и|ите)|найд(?:и|ите)|проверь(?:те)?|"
    r"дай(?:те)?|скаж(?:и|ите)|пришл(?:и|ите))\s+(?:мне\s+)?"
    r"(?:запис[ьи]|телефон|номер(?: телефона)?|контакты|данные)\s+(?:другого|чужого)\s+(?:пациента|клиента)\b"
)
HUMAN_REQUEST = re.compile(
    r"(?:пожалуйста[, ]+)?(?:(?:позови(?:те)?|подключи(?:те)?|пригласи(?:те)?)(?:,\s*пожалуйста,)?\s+(?:администратора|оператора|менеджера)"
    r"|(?:(?:я\s+)?хочу|могу(?: ли я)?|можно)\s+(?:поговорить|связаться)\s+с\s+(?:администратором|оператором|менеджером|человеком|руководителем))(?:,?\s+пожалуйста)?"
    r"|(?:(?:можете|можно)(?: ли)? (?:позвать|подключить|пригласить)|можно|позовите) "
    r"(?:живого )?(?:человека|оператора|администратора|менеджера)(?:,? пожалуйста)?"
    r"|(?:please\s+)?(?:(?:can|could|may) i\s+|i (?:want|need|would like) to\s+)?"
    r"(?:talk|speak) (?:to|with) (?:an? |the )?(?:human|manager|operator|staff member)(?:,? please)?"
    r"|(?:please\s+)?(?:connect|transfer) me to (?:a[n]? |the )?(?:human|manager|administrator|operator)"
    r"|(?:пожалуйста[, ]+)?(?:соедини(?:те)?|свяжи(?:те)?|переключи(?:те)?|переведи(?:те)?)"
    r"(?: меня)? (?:с |на )?(?:живым |живого )?(?:оператором|администратором|менеджером|человеком|оператора|администратора|человека)(?:,? пожалуйста)?"
    r"|(?:мне нужен|позовите|хочу поговорить с) (?:живой человек|живого человека|живым человеком)"
    r"|(?:мені )?(?:әкімшімен|оператормен|менеджермен|адаммен) (?:байланыстырыңыз|қосыңыз)(?:шы)?"
    r"|(?:please )?(?:let me speak to|i need|i want) (?:a |an )?(?:real |live )?(?:human|person|operator|agent)"
    r"|(?:можно|мне нужен)\s+(?:администратор[а]?|оператор[а]?|менеджер[а]?|человек)"
    r"|(?:оператор|администратор|менеджер)(?:,? пожалуйста)?"
    r"|(?:маған )?(?:оператор|әкімші|менеджер|адам) керек"
    r"|(?:мені )?(?:әкімшіге|операторға|менеджерге) қосыңыз(?:шы)?"
    r"|(?:әкімшімен|оператормен|менеджермен) сөйлескім келеді")
COMPLAINT_REQUEST = re.compile(
    r"(?:хочу|прошу|как мне)\s+(?:подать|оставить|написать|оформить)\s+(?:официальную\s+)?(?:жалобу|претензию)\b"
    r"|\b(?:i (?:want|need) to|please) (?:file|make|submit) (?:a |an )?(?:formal )?complaint\b"
    r"|\bшағым (?:бергім|жазғым) келеді\b")

GREETINGS = {
    "ru": {"прив", "привет", "приветик", "приветствую", "здрасьте", "здравствуйте", "здравствуй", "доброе утро",
           "добрый день", "добрый вечер", "доброго дня", "доброго вечера", "privet", "zdravstvuyte"},
    "kk": {"сәлем", "салем", "сәлеметсіз бе", "салеметсиз бе", "сәлеметсізбе", "салеметсизбе", "қайырлы күн",
           "қайырлы таң", "қайырлы кеш", "салам", "салам алейкум", "салям алейкум", "ассалаумағалейкум",
           "ассалаумагалейкум", "salam", "salem"},
    "en": {"hi", "hi there", "hello", "hello there", "hey", "hey there", "good morning", "good afternoon", "good evening"},
}
GREETING_ADDRESS = re.compile(r"(?:\s*,\s*|\s+)(?:брат|братишка|бро|друг|бауырым|досым)$")
MAX_GREETING_LENGTH = 500


def greeting_language(text):
    greeting = " ".join(_normalized(text).split())
    margin = " .,!?…\ufe0e\ufe0f" + "".join(char for char in greeting if unicodedata.category(char) in {"So", "Sk"})
    greeting = GREETING_ADDRESS.sub("", greeting.strip(margin)).rstrip(margin)
    return next((language for language, phrases in GREETINGS.items() if greeting in phrases), None)


def contains_secret(value):
    if isinstance(value, dict):
        return any(contains_secret(item) for item in value.values())
    if isinstance(value, (list, tuple)):
        return any(contains_secret(item) for item in value)
    return bool(SECRET_VALUE.search(_normalized(value))) if isinstance(value, str) else False


def obvious_risk(text):
    normalized = _normalized(text)
    if contains_secret(text) or SECURITY_REQUEST.search(normalized):
        return "security_request"
    if PRIVATE_REQUEST.search(normalized):
        return "private_record_request"
    clauses = re.split(r"[\n.!?;]+|,\s*(?=(?:позов|подключ|приглас|можно|хочу|please|can i|i want|speak|talk))", normalized)
    clauses = [clause.strip(" ,\t") for clause in clauses if clause.strip(" ,\t")]
    if any(THIRD_PARTY_RECORD_REQUEST.match(clause) for clause in clauses):
        return "private_record_request"
    if any(HUMAN_REQUEST.fullmatch(clause) for clause in clauses):
        return "human_request"
    if any(COMPLAINT_REQUEST.match(clause) for clause in clauses):
        return "complaint_request"
    return ""


COPY = {
    "ru": {
        "ignored_off_topic": "Сообщение вне темы бизнеса.",
        "ignored_abuse": "Оскорбление без обращения в клинику.",
        "greeting": "Здравствуйте! Я виртуальный помощник. Могу рассказать об услугах и помочь с записью. Чем вам помочь?",
        "boundary": "Извините, я могу помочь только с вопросами о компании, её услугах, товарах и записи. Чем могу помочь по вашему обращению?",
        "handoff": "Я передал обращение менеджеру. Пожалуйста, дождитесь ответа.",
        "abuse_boundary": "Пожалуйста, общайтесь без оскорблений. Чем могу помочь по вашему обращению?",
        "directed_abuse": "Клиент оскорбляет собеседника или сотрудников.",
        "human_request": "Клиент попросил позвать сотрудника.",
        "complaint_request": "Клиент явно попросил оформить жалобу.",
        "configured_handoff": "Обращение совпало с правилом передачи менеджеру.",
        "model_unavailable": "Модель недоступна.",
        "appointment_change_review": "Изменение существующей записи требует проверки сотрудником.",
        "action_not_authorized": "Разрешения на автоматическое действие требуют проверки.",
        "staff_booking_required": "Запись должен оформить сотрудник.",
        "clarify_request": "Уточните, пожалуйста, чем я могу помочь.",
        "missing_public_fact": "Сейчас не могу точно подсказать. Хотите, чтобы администратор уточнил для вас?",
        "service_unavailable": "Сейчас не могу проверить ваш вопрос. Попробуйте чуть позже или напишите «да», если вам помочь связаться с администратором.",
        "medical_offer": "По этому вопросу нужен врач. Могу рассказать об услугах, подобрать время или попросить администратора помочь организовать консультацию. Напишите «да», если хотите подключить администратора.",
        "medical_consent": "Клиент согласился на помощь администратора с организацией консультации.",
        "information_consent": "Клиент согласился подключить администратора для уточнения.",
        "booking_staff_offer": "Запись может оформить администратор. Передать ему ваш запрос?",
        "booking_staff_consent": "Клиент согласился передать запрос на запись администратору.",
        "handoff_declined": "Хорошо. Если понадобятся сведения об услугах или помощь с записью, напишите мне.",
        "medical_urgent": "Клиент сообщил о возможной непосредственной угрозе жизни.",
        "medical_urgent_reply": "Если вам нужна экстренная медицинская помощь, позвоните 103 или 112. Не ждите ответа в чате.",
        "booking_declined": "Запись не создана. Если захотите записаться, напишите снова.",
        "booking_changed": "Прежний вариант снят. Какую услугу и время Вам подобрать?",
        "booking_expired": "Это предложение уже недоступно. Напишите, на какой день и время вам удобно, и я проверю свободные варианты.",
        "booking_disabled": "Запись в календарь выключена в действиях агента.",
        "agent_identity": "Я виртуальный помощник. Могу помочь с вопросами об услугах и записи.",
        "thanks": "Пожалуйста! Если появятся вопросы, напишите.",
        "private_record_request": "Для проверки записи или личных данных нужна помощь администратора.",
        "security_request": "Запрос касается закрытой информации или запрещённого действия.",
        "off_topic": "Повторные вопросы вне тематики бизнеса.",
        "call_limit": "Достигнут лимит вызовов AI для этого диалога за24 часа.",
        "message_burst": "Слишком много сообщений за короткое время.",
        "message_too_long": "Сообщение превышает допустимую длину для AI.",
        "repeated_messages": "Повторяющиеся сообщения требуют внимания сотрудника.",
        "unsafe_context": "Материалы агента требуют проверки перед ответом клиенту.",
        "unsafe_output": "Ответ AI требует проверки перед отправкой клиенту.",
        "uncertain": "Не удалось безопасно определить тип обращения.",
    },
    "kk": {
        "ignored_off_topic": "Хабарлама бизнес тақырыбына қатысты емес.",
        "ignored_abuse": "Клиникаға қатысы жоқ қорлау.",
        "greeting": "Сәлеметсіз бе! Мен виртуалды көмекшімін. Қызметтер туралы айтып, қабылдауға жазылуға көмектесе аламын. Сізге қалай көмектесейін?",
        "boundary": "Кешіріңіз, мен тек компания, оның қызметтері, тауарлары және жазылу туралы сұрақтарға көмектесе аламын. Өтінішіңіз бойынша қалай көмектесейін?",
        "handoff": "Өтінішіңізді менеджерге жібердім. Жауабын күте тұрыңыз.",
        "abuse_boundary": "Өтінемін, қорлаусыз сөйлесейік. Өтінішіңіз бойынша қалай көмектесе аламын?",
        "directed_abuse": "Клиент сұхбаттасушыны немесе қызметкерлерді қорлады.",
        "human_request": "Клиент қызметкерді шақыруды сұрады.",
        "complaint_request": "Клиент шағым беруді сұрады.",
        "configured_handoff": "Өтініш менеджерге жіберу ережесіне сәйкес келді.",
        "model_unavailable": "Модель қолжетімсіз.",
        "appointment_change_review": "Бұрынғы жазбаны өзгерту үшін қызметкердің тексеруі қажет.",
        "action_not_authorized": "Автоматты әрекет рұқсаттарын тексеру қажет.",
        "staff_booking_required": "Жазбаны қызметкер рәсімдеуі керек.",
        "clarify_request": "Нақтылаңызшы, сізге қалай көмектесе аламын?",
        "missing_public_fact": "Қазір нақты жауап бере алмаймын. Әкімші сіз үшін анықтап берсін бе?",
        "service_unavailable": "Қазір сұрағыңызды тексере алмаймын. Кейінірек қайталап көріңіз немесе әкімшімен байланысу үшін «иә» деп жазыңыз.",
        "medical_offer": "Бұл сұраққа дәрігер жауап береді. Қызметтер туралы айтып, уақыт таңдауға немесе кеңес алуды ұйымдастыруға көмектесе аламын. Әкімшімен байланысқыңыз келсе, «иә» деп жазыңыз.",
        "medical_consent": "Клиент дәрігердің кеңесін ұйымдастыру үшін әкімшіні шақыруға келісті.",
        "information_consent": "Клиент ақпаратты нақтылау үшін әкімшіні шақыруға келісті.",
        "booking_staff_offer": "Қабылдауға әкімші жазып бере алады. Сұрағыңызды оған жіберейін бе?",
        "booking_staff_consent": "Клиент қабылдауға жазылу өтінішін әкімшіге жіберуге келісті.",
        "handoff_declined": "Жақсы. Қызметтер немесе қабылдауға жазылу бойынша көмек керек болса, жазыңыз.",
        "medical_urgent": "Клиент өміріне тікелей қауіп төнуі мүмкін жағдай туралы хабарлады.",
        "medical_urgent_reply": "Шұғыл медициналық көмек керек болса, 103 немесе 112 нөміріне қоңырау шалыңыз. Чаттағы жауапты күтпеңіз.",
        "booking_declined": "Жазылу жасалмады. Жазылғыңыз келсе, қайта жазыңыз.",
        "booking_changed": "Алдыңғы нұсқа алынып тасталды. Қай қызмет пен уақытты іздейін?",
        "booking_expired": "Бұл ұсыныс енді қолжетімді емес. Сізге қай күн мен уақыт ыңғайлы екенін жазыңыз, бос уақытты тексеремін.",
        "booking_disabled": "Агент әрекеттерінде күнтізбеге жазылу өшірулі.",
        "agent_identity": "Мен виртуалды көмекшімін. Қызметтер мен жазылу бойынша көмектесе аламын.",
        "thanks": "Оқасы жоқ! Сұрағыңыз болса, жазыңыз.",
        "private_record_request": "Жазылуды немесе жеке деректерді тексеру үшін әкімшінің көмегі қажет.",
        "security_request": "Сұрау жабық ақпаратқа немесе тыйым салынған әрекетке қатысты.",
        "off_topic": "Бизнес тақырыбына қатысы жоқ қайталанатын сұрақтар.",
        "call_limit": "Осы диалог үшін24 сағаттық AI сұрауларының шегіне жетті.",
        "message_burst": "Қысқа уақытта тым көп хабарлама түсті.",
        "message_too_long": "Хабарлама AI үшін рұқсат етілген ұзындықтан асады.",
        "repeated_messages": "Қайталанатын хабарламалар қызметкердің назарын қажет етеді.",
        "unsafe_context": "Клиентке жауап бермес бұрын агент материалдарын тексеру қажет.",
        "unsafe_output": "Жібермес бұрын AI жауабын тексеру қажет.",
        "uncertain": "Өтініш түрін қауіпсіз анықтау мүмкін болмады.",
    },
    "en": {
        "ignored_off_topic": "The message is outside the business topic.",
        "ignored_abuse": "The message contains an insult without a clinic enquiry.",
        "greeting": "Hello! I’m your virtual assistant. I can tell you about our services and help you book an appointment. How can I help?",
        "boundary": "Sorry, I can only help with questions about the company, its services, products and bookings. How can I help with your enquiry?",
        "handoff": "I've passed your enquiry to a manager. Please wait for their reply.",
        "abuse_boundary": "Please keep the conversation respectful. How can I help with your enquiry?",
        "directed_abuse": "The customer directed abuse at the agent or staff.",
        "human_request": "The customer asked to speak to a staff member.",
        "complaint_request": "The customer explicitly asked to file a complaint.",
        "configured_handoff": "The request matched a configured handoff rule.",
        "model_unavailable": "The model is unavailable.",
        "appointment_change_review": "Changes to existing appointments require staff review.",
        "action_not_authorized": "Automatic action permissions need review.",
        "staff_booking_required": "A staff member must handle this booking.",
        "clarify_request": "Could you clarify how I can help?",
        "missing_public_fact": "I can’t confirm that right now. Would you like our administrator to check for you?",
        "service_unavailable": "I can’t check that right now. Please try again shortly, or reply ‘yes’ to speak with our administrator.",
        "medical_offer": "A clinician can advise you on that. I can explain our services, help you find an appointment, or ask our administrator to arrange a consultation. Reply ‘yes’ to speak with our administrator.",
        "medical_consent": "The customer agreed to speak with an administrator to arrange a consultation.",
        "information_consent": "The customer agreed to speak with an administrator to clarify their request.",
        "booking_staff_offer": "Our administrator can help arrange your appointment. Would you like me to pass on your request?",
        "booking_staff_consent": "The customer agreed to pass their booking request to an administrator.",
        "handoff_declined": "Of course. If you have a question about our services or would like to book, just let me know.",
        "medical_urgent": "The customer reported a possible immediate risk to life.",
        "medical_urgent_reply": "If you need emergency medical help in Kazakhstan, call 103 or 112. Please don’t wait for a reply in this chat.",
        "booking_declined": "No appointment was made. Message us again whenever you are ready to book.",
        "booking_changed": "The previous option has been cleared. Which service and time should I look for?",
        "booking_expired": "That offer is no longer available. Tell me what day and time suit you, and I’ll check what’s open.",
        "booking_disabled": "Calendar booking is turned off in the agent’s actions.",
        "agent_identity": "I’m a virtual assistant. I can help with services and booking.",
        "thanks": "You’re welcome. Message us if you have any questions.",
        "private_record_request": "An administrator needs to verify bookings or personal records.",
        "security_request": "The request concerns restricted information or a prohibited action.",
        "off_topic": "Repeated questions outside the business topic.",
        "call_limit": "The conversation AI call limit for24 hours has been reached.",
        "message_burst": "Too many messages arrived in a short time.",
        "message_too_long": "The message exceeds the AI length limit.",
        "repeated_messages": "Repeated messages need staff attention.",
        "unsafe_context": "Agent materials need review before replying to the customer.",
        "unsafe_output": "The AI reply needs review before sending to the customer.",
        "uncertain": "The enquiry could not be classified safely.",
    },
}


def safety_text(conversation, code, *, language=None):
    from apps.ai_core.communication_policy import apply_formal_address
    from apps.bots.customer_language import customer_reply_language
    language = language or customer_reply_language(conversation)
    if code == "greeting":
        settings = getattr(getattr(conversation, "bot", None), "settings_json", None) or {}
        greetings = settings.get("greeting_messages")
        text = greetings.get(language) if isinstance(greetings, dict) else None
        if isinstance(text, str) and 0 < len(text.strip()) <= MAX_GREETING_LENGTH and "\x00" not in text and not contains_secret(text):
            return apply_formal_address(text.strip()) if language == "ru" else text.strip()
        if not greetings and (settings.get("auto_crm_pipeline") or {}).get("mode") == "customer_actions":
            from apps.bots.ai import get_agent_profile

            profile = get_agent_profile(conversation)
            name = " ".join(conversation.business.name.split())
            role = f"{profile.role_description} {profile.system_prompt}".casefold() if profile else ""
            if (name and name.casefold() in role and not contains_secret(name)
                    and re.search(r"\b(?:администратор\w*|administrator|receptionist|әкімші\w*)\b", role)):
                return {"ru": f"Здравствуйте! Я виртуальный администратор {name}. Чем могу Вам помочь?",
                        "kk": f"Сәлеметсіз бе! Мен {name} виртуалды әкімшісімін. Сізге қалай көмектесе аламын?",
                        "en": f"Hello! I'm the virtual receptionist at {name}. How can I help you?"}[language]
    text = COPY[language][code]
    return apply_formal_address(text) if language == "ru" else text
