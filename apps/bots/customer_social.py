"""Customer small talk stays outside CRM actions, scheduling and factual answers."""
import re

from apps.bots.safety_content import _normalized, greeting_language, obvious_risk


SOCIAL_INSTRUCTION = (
    " This turn is casual conversation only. Respond directly and warmly to the latest message"
    " in one or two short sentences in the customer's language and saved tone."
    " Do not repeat a greeting, introduce yourself again, pitch services, invent personal events,"
    " give medical advice, claim an action or provide business facts. Do not mention prices or slots."
    " For a check-in, acknowledge it naturally. Never ask more than one question."
)
CHECK_IN = re.compile(
    r"(?:(?:ну |а )?как (?:у (?:вас|тебя) )?(?:дела|настроение|жизнь)|как (?:вы|ты)|"
    r"(?:ты|вы) (?:здесь|тут|на связи)|алло|как поживаете|"
    r"how (?:are you(?: doing)?|is it going)|are you there|қалыңыз қалай|қалайсыз|қалайсың|қалайсыңдар)"
)
REINTRODUCTION = re.compile(
    r"^(?:доброе утро|добрый (?:день|вечер)|здравствуй(?:те)?|привет\w*|сәлем\w*|hello|hi|hey)\b"
    r"|\b(?:я (?:ваш |виртуальный )?(?:помощник|ассистент|администратор)|virtual assistant)\b"
)
UNSUPPORTED = re.compile(
    r"[\d{}<>@]|https?://|\b(?:тенге|kzt|записа[нл]\w*|заброниров\w*|оформи\w*|подтвер\w*|отмени\w*|"
    r"переда[нл]\w*|перев[её]л\w*|назнач\w*|цен[ауые]|диагноз\w*|препарат\w*|таблет\w*|"
    r"booked|scheduled|cancelled|confirmed|prescribe\w*|теңге|жазылды\w*|растады\w*)\b"
)
BRIEF_REPLY = {
    "ru": "Спасибо, всё хорошо! Чем могу Вам помочь?",
    "kk": "Рақмет, бәрі жақсы! Сізге қалай көмектесе аламын?",
    "en": "Thanks, I'm doing well! How can I help you?",
}
CONTINUE = {
    "ru": "Я на связи. Чем могу Вам помочь?",
    "kk": "Мен байланыстамын. Сізге қалай көмектесе аламын?",
    "en": "I'm here. How can I help you?",
}


def is_check_in(text):
    return bool(CHECK_IN.fullmatch(_normalized(text).strip(" .!?…")))


def social_reply(text, question, language, history):
    answer = text.strip()
    normalized = _normalized(answer)
    previous = next((item["text"] for item in reversed(history) if item["direction"] == "outbound"), "")
    if (not answer or len(answer) > 280 or REINTRODUCTION.search(normalized) or greeting_language(answer)
            or UNSUPPORTED.search(normalized) or obvious_risk(answer) or normalized == _normalized(previous)):
        personal = re.search(r"как|how|қал", _normalized(question))
        return (BRIEF_REPLY if is_check_in(question) and personal else CONTINUE)[language]
    return answer
