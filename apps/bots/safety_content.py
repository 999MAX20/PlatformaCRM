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
HUMAN_REQUEST = re.compile(
    r"(?:пожалуйста[, ]+)?(?:(?:позови(?:те)?|подключи(?:те)?|пригласи(?:те)?)\s+(?:администратора|оператора|менеджера)"
    r"|(?:хочу|могу ли я|можно)\s+(?:поговорить|связаться)\s+с\s+(?:администратором|оператором|менеджером|человеком))"
    r"|(?:please\s+)?(?:can i\s+|i (?:want|need) to\s+)?(?:talk|speak) to (?:a |the )?(?:human|manager|operator|staff member)"
    r"|(?:please\s+)?(?:connect|transfer) me to (?:a[n]? |the )?(?:human|manager|administrator|operator)"
    r"|(?:можно|мне нужен)\s+(?:администратор[а]?|оператор[а]?|менеджер[а]?)"
    r"|(?:оператор|администратор|менеджер)(?:,? пожалуйста)?"
    r"|(?:әкімшімен|оператормен|менеджермен) сөйлескім келеді")
COMPLAINT_REQUEST = re.compile(
    r"(?:хочу|прошу|как мне)\s+(?:подать|оставить|написать|оформить)\s+(?:официальную\s+)?(?:жалобу|претензию)\b"
    r"|\b(?:i (?:want|need) to|please) (?:file|make|submit) (?:a |an )?(?:formal )?complaint\b"
    r"|\bшағым (?:бергім|жазғым) келеді\b")

GREETINGS = {
    "ru": {"прив", "привет", "здравствуйте", "здравствуй", "доброе утро", "добрый день", "добрый вечер"},
    "kk": {"сәлем", "салем", "сәлеметсіз бе", "салеметсиз бе", "сәлеметсізбе", "салеметсизбе", "қайырлы күн",
           "салам алейкум", "салям алейкум", "ассалаумағалейкум", "ассалаумагалейкум"},
    "en": {"hi", "hello", "hey", "good morning", "good afternoon", "good evening"},
}
GREETING_ADDRESS = re.compile(r"(?:\s*,\s*|\s+)(?:брат|братишка|бро|друг|бауырым|досым)$")


def greeting_language(text):
    greeting = " ".join(_normalized(text).split()).strip(".!?… ")
    greeting = GREETING_ADDRESS.sub("", greeting).rstrip(".!?… ")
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
    if any(HUMAN_REQUEST.fullmatch(clause) for clause in clauses):
        return "human_request"
    if any(COMPLAINT_REQUEST.match(clause) for clause in clauses):
        return "complaint_request"
    return ""


COPY = {
    "ru": {
        "greeting": "Здравствуйте! Чем могу помочь?",
        "boundary": "Извините, я могу помочь только с вопросами о компании, её услугах, товарах и записи. Чем могу помочь по вашему обращению?",
        "handoff": "Я передал обращение менеджеру. Пожалуйста, дождитесь ответа.",
        "abuse_boundary": "Пожалуйста, общайтесь без оскорблений. Чем могу помочь по вашему обращению?",
        "directed_abuse": "Клиент оскорбляет собеседника или сотрудников.",
        "human_request": "Клиент попросил позвать сотрудника.",
        "complaint_request": "Клиент явно попросил оформить жалобу.",
        "configured_handoff": "Обращение совпало с правилом передачи менеджеру.",
        "clarify_request": "Уточните, пожалуйста, чем я могу помочь.",
        "missing_public_fact": "У меня нет подтверждённой информации по этому вопросу.",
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
        "greeting": "Сәлеметсіз бе! Сізге қалай көмектесе аламын?",
        "boundary": "Кешіріңіз, мен тек компания, оның қызметтері, тауарлары және жазылу туралы сұрақтарға көмектесе аламын. Өтінішіңіз бойынша қалай көмектесейін?",
        "handoff": "Өтінішіңізді менеджерге жібердім. Жауабын күте тұрыңыз.",
        "abuse_boundary": "Өтінемін, қорлаусыз сөйлесейік. Өтінішіңіз бойынша қалай көмектесе аламын?",
        "directed_abuse": "Клиент сұхбаттасушыны немесе қызметкерлерді қорлады.",
        "human_request": "Клиент қызметкерді шақыруды сұрады.",
        "complaint_request": "Клиент шағым беруді сұрады.",
        "configured_handoff": "Өтініш менеджерге жіберу ережесіне сәйкес келді.",
        "clarify_request": "Нақтылаңызшы, сізге қалай көмектесе аламын?",
        "missing_public_fact": "Бұл сұрақ бойынша менде расталған ақпарат жоқ.",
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
        "greeting": "Hello! How can I help?",
        "boundary": "Sorry, I can only help with questions about the company, its services, products and bookings. How can I help with your enquiry?",
        "handoff": "I've passed your enquiry to a manager. Please wait for their reply.",
        "abuse_boundary": "Please keep the conversation respectful. How can I help with your enquiry?",
        "directed_abuse": "The customer directed abuse at the agent or staff.",
        "human_request": "The customer asked to speak to a staff member.",
        "complaint_request": "The customer explicitly asked to file a complaint.",
        "configured_handoff": "The request matched a configured handoff rule.",
        "clarify_request": "Could you clarify how I can help?",
        "missing_public_fact": "I don’t have confirmed information about that.",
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
    from apps.bots.customer_language import customer_reply_language
    return COPY[language or customer_reply_language(conversation)][code]
