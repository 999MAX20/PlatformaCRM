import re
from heapq import nlargest


WORD = re.compile(r"[^\W_]{3,}")
STOP_WORDS = frozenset(
    "about are can could does for have how the there this what when where which with would you your "
    "вас для есть как какие какой можно ли мне нас пожалуйста подскажите про скажите сколько что это "
    "бар бізге қандай қанша қайда қалай үшін сіз сізде туралы маған екен айтыңыз".split()
)


def _words(text):
    return WORD.findall(text.casefold().replace("ё", "е"))


def _matching_score(words, text):
    tokens = set(_words(text))
    prefixes = {token[:5] for token in tokens if len(token) >= 5}
    return sum(2 if word in tokens else int(len(word) >= 5 and word[:5] in prefixes) for word in words)


def is_knowledge_excerpt(quote, content):
    """Require a full line or sentence from the stored source."""
    for line in content.splitlines():
        line = line.strip()
        if quote == line or quote in re.split(r"(?<=[.!?。])\s+", line):
            return True
    return False


def get_business_knowledge_context(business, limit=8, query="", *, agent=None):
    from apps.ai_core.knowledge import agent_knowledge

    items = agent_knowledge(business=business, agent=agent).filter(is_active=True).order_by("category", "title", "pk")
    items = items.values("id", "title", "category", "content")
    if not query.strip():
        return list(items[:limit])
    words = list(dict.fromkeys(word for word in _words(query) if word not in STOP_WORDS))[:24]
    if not words or limit <= 0:
        return []

    def matches():
        for item in items.iterator(chunk_size=128):
            score = 3 * _matching_score(words, item["title"]) + _matching_score(words, item["content"])
            if score:
                yield score, item

    return [item for _, item in nlargest(limit, matches(), key=lambda match: match[0])]
