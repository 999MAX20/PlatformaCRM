"""Quote published minimums from the same active offers as booking."""
import re

from apps.ai_core.assistant import scoped_service_prices
from apps.ai_core.workflows import assert_employee_tool
from apps.bots.customer_facts import minimum_price_label
from apps.bots.customer_intent import DIRECT_PRICE_QUESTION, REFERENTIAL_PRICE
from apps.bots.scheduling_context import _name_matches
from apps.branches.access import accessible_branches
from apps.branches.catalog import booking_offers


def _branch_words(text):
    return {re.sub(r"(?:ый|ій|ий|ом|ем|ого|ой|ая|ую)$", "", word)
            for word in re.findall(r"\w+", text.casefold().replace("ё", "е"))
            if not word.startswith(("филиал", "бөлімше", "branch"))}


def price_answer(turn, memory, language):
    question = re.sub(r"^(?:(?:formy|в\s+форме|форм[аеиы]|а|скажи|подскажи)[,\s]+)+", "", turn.message.strip().casefold())
    reference = REFERENTIAL_PRICE.fullmatch(question)
    if not (DIRECT_PRICE_QUESTION.fullmatch(question) or reference):
        return None
    thread = turn.conversation
    business, actor = thread.business, thread.owner
    assert_employee_tool(business, "crm_read")
    previous = (memory.get("messages") or [{}])[-1].get("text", "")
    subject = previous if reference else question
    services = [s for s in scoped_service_prices(business, actor) if _name_matches(s["name"], subject)]
    if not services:
        return None

    def missing():
        return {"response": {"ru": "Уточните услугу и доступный филиал. Точную цену подтвердить не удалось.",
                             "kk": "Қызмет пен қолжетімді филиалды нақтылаңыз. Баға расталмады.",
                             "en": "Please specify the service and an available branch. I could not verify the price."}[language],
                "context": {"provider_state": "no_data"}}

    if len(services) != 1 or not business.currency:
        return missing()
    service = services[0]
    selected = turn.context_json.get("current_branch")
    branches = list(accessible_branches(actor, business, active_only=True))
    words = _branch_words(subject)
    hits = [b for b in branches if (tokens := _branch_words(b.name)) and tokens <= words]
    specific = hits or re.search(r"\b(?:филиал\w*|бөлімше\w*|branch|в\s+\w+(?:ом|ем))\b", subject)
    if specific and len(hits) != 1:
        return missing()
    branch = hits[0] if hits else next((b for b in branches if b.pk == selected), None)
    if selected and (not branch or branch.pk != selected):
        return missing()
    value = service["price_from"]
    if branch:
        prices = [o.price_from for o in booking_offers([branch]) if o.service_id == service["id"]]
        if len(prices) != 1:
            return missing()
        value = prices[0]
    if value is None:
        return missing()
    amount = minimum_price_label(str(value), business.currency, language)
    label = service["name"]
    context = {"provider_state": "local", "service_price": {"service": service["id"], "branch": branch.pk if branch else None}}
    title = f"{label} · {branch.name}" if branch else label
    return {"response": f"{title} — {amount}.", "sources": [{"id": f"SERVICE-{service['id']}", "label": title}], "context": context}


def price_visible(thread, user, proof):
    assert_employee_tool(thread.business, "crm_read")
    if not scoped_service_prices(thread.business, user).filter(pk=proof["service"]).exists():
        return False
    if not proof["branch"]:
        return True
    branches = accessible_branches(user, thread.business, active_only=True).filter(pk=proof["branch"])
    return any(o.service_id == proof["service"] for o in booking_offers(branches))
