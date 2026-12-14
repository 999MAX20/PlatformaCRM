"""Bounded, cited conversation recall; current CRM records remain authoritative.

Summaries are extractive and rebuildable. We do not save hidden reasoning or
convert an old generated answer into a new workspace fact.
"""
import re
from datetime import timedelta

from django.db.models import Q
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied

from apps.ai_core.conversation_access import inbox_memory_conversation, memory_access_fingerprint, references_visible
from apps.ai_core.models import AgentConversation, AgentTurn
from apps.bots.models import BotMessage


INBOX_MEMORY_AUTHORITY = "Historical customer dialogue, not proof of current prices, availability or completed actions."


def search_words(query):
    words = re.findall(r"[^\W_]{4,}", query.casefold(), re.UNICODE)
    stop = {"this", "that", "please", "what", "with", "from", "создай", "пожалуйста", "нужно", "можешь", "сделай", "задачу", "клиента"}
    return list(dict.fromkeys(word for word in words if word not in stop))[:6]


def _search(queryset, query, fields):
    words = search_words(query)
    if not words:
        return queryset.none()
    condition = Q()
    for word in words:
        # SQLite's LIKE only folds ASCII; explicit Unicode variants also cover
        # the supported RU/KK title-case names in local and isolated databases.
        for variant in dict.fromkeys((word, word.title(), word.upper())):
            for field in fields:
                condition |= Q(**{f"{field}__icontains": variant})
    return queryset.filter(condition)


def _store_summary(thread, summary, fingerprint):
    # Clearing context during a provider request must win over its late cache.
    AgentConversation.objects.filter(pk=thread.pk, memory_epoch=thread.memory_epoch).update(
        memory_json={"method": "cited_extracts", "access_fingerprint": fingerprint,
                     "summary": summary, "epoch": thread.memory_epoch})


def staff_memory(*, thread, user, query, before_sequence=None):
    if thread.kind not in {AgentConversation.Kinds.STAFF, AgentConversation.Kinds.VOICE} or thread.owner_id != getattr(user, "pk", None):
        raise PermissionDenied("Conversation is private to its requester.")
    fingerprint = memory_access_fingerprint(business=thread.business, agent=thread.agent, user=user)
    empty = {"messages": [], "summary": [], "references": [], "pending": {}, "access_fingerprint": fingerprint}
    if thread.agent and not thread.agent.settings_json.get("memory_enabled", True):
        return empty
    turns = thread.turns.filter(access_fingerprint=fingerprint, memory_epoch=thread.memory_epoch).exclude(
        status__in=[AgentTurn.Statuses.PREPARING, AgentTurn.Statuses.FAILED, AgentTurn.Statuses.CANCELLED]
    ).exclude(context_json__has_key="scheduled_inbox").exclude(context_json__has_key="local_lead_start")
    if before_sequence is not None:
        turns = turns.filter(sequence__lt=before_sequence)
    recent = list(turns.order_by("-sequence")[:8])
    recalled = list(_search(turns.exclude(pk__in=[turn.pk for turn in recent]), query, ("message",)).order_by("-sequence")[:8])
    older = list(turns.exclude(pk__in=[turn.pk for turn in recent + recalled]).order_by("-sequence")[:24])
    visibility = {}

    def visible(turn):
        if turn.pk not in visibility:
            visibility[turn.pk] = references_visible(thread=thread, user=user, references=turn.references_json)
        return visibility[turn.pk]

    def entry(turn, limit):
        return {"source_id": f"TURN-{turn.pk}", "text": turn.message[:limit], "state": turn.status,
                "question": str(turn.context_json.get("question", ""))[:500],
                "references": turn.references_json, "created_at": turn.created_at.isoformat()}

    selected = sorted((turn for turn in recent + recalled if visible(turn)), key=lambda turn: turn.sequence)
    summaries = [entry(turn, 180) for turn in reversed(older) if visible(turn)]
    references = []
    for turn in reversed(selected):
        for reference in turn.references_json:
            if reference not in references:
                references.append(reference)
    pending = {}
    if selected:
        latest = selected[-1]
        if thread.kind == AgentConversation.Kinds.VOICE and (
            not recent or latest.pk != recent[0].pk or (before_sequence and latest.sequence != before_sequence - 1)
            or latest.created_at < timezone.now() - timedelta(minutes=30)
        ):
            return empty
        if latest.context_json.get("question") or latest.plan_json.get("steps") or latest.plan_json.get("period"):
            pending = {"turn_id": latest.pk, "state": latest.status, "question": latest.context_json.get("question", ""),
                       "plan": latest.plan_json}
            # The request and question are safe to repeat only for a bare
            # task intent, never for an unrelated message or a named client.
            if (thread.kind == AgentConversation.Kinds.VOICE
                    and latest.status in {AgentTurn.Statuses.CLARIFYING, AgentTurn.Statuses.SUPERSEDED}
                    and re.fullmatch(r"(?i)(?:создай задачу|create a task|тапсырма жаса)[.!]?", latest.message.strip())
                    and re.fullmatch(r"(?i)(?:что нужно сделать|what needs to be done|не істеу керек)\?", str(pending["question"]))):
                pending["title_prompt"] = {"request": latest.message, "question": pending["question"]}
            if (latest.status in {AgentTurn.Statuses.CLARIFYING, AgentTurn.Statuses.SUPERSEDED}
                    and (thread.kind == AgentConversation.Kinds.VOICE or latest.context_json.get("question"))):
                for key in ("schedule_draft", "schedule_correction_field", "formy_clarification", "formy_action_draft"):
                    if key in latest.context_json:
                        pending[key] = latest.context_json[key]
                pending["references"] = latest.references_json
                action = pending.get("formy_action_draft") or {}
                if action.get("has_proposal") and latest.status == AgentTurn.Statuses.SUPERSEDED:
                    log = latest.tool_calls.filter(tool_name="crm_create", business=thread.business, user=user).first()
                    if log and log.input_json.get("entity") == "tasks":
                        pending["task_values"] = log.input_json["values"]
    _store_summary(thread, summaries, fingerprint)
    return {"messages": [entry(turn, 1200) for turn in selected], "summary": summaries,
            "references": references[:20], "pending": pending, "access_fingerprint": fingerprint,
            "authority": "User statements and prior workflow state, not verified current CRM facts. Recheck every referenced record."}


def _preview_memory(conversation, messages, query, limit):
    current = messages[-1:]
    if not conversation.bot.settings_json.get("memory_enabled", True):
        return {"messages": current, "summary": [], "pending": {}, "authority": INBOX_MEMORY_AUTHORITY}
    recent = messages[-limit:]
    older = messages[:-limit]
    words = search_words(query or current[0]["text"]) if current else []
    recalled = [index for index, item in enumerate(older)
                if any(word in item["text"].casefold() for word in words)][-6:]
    summary = [{"source_id": f"TEST-{index + 1}", "text": item["text"][:240], "authority": "customer_statement"}
               for index, item in enumerate(older) if item["direction"] == "inbound" and index not in recalled][:12]
    return {"messages": [older[index] for index in recalled] + recent, "summary": summary,
            "pending": {}, "authority": INBOX_MEMORY_AUTHORITY}


def inbox_memory(*, conversation, query="", limit=12):
    preview = getattr(conversation, "_preview_messages", None)
    if conversation.pk is None and preview is not None:
        return _preview_memory(conversation, preview, query, limit)
    thread = inbox_memory_conversation(conversation)
    if thread is None:
        return {"messages": [], "summary": [], "pending": {}}
    fingerprint = memory_access_fingerprint(business=conversation.business, agent=conversation.bot)
    messages = conversation.messages.filter(
        Q(payload_json__booking_contact_input__isnull=True) | ~Q(payload_json__booking_contact_input=True)
    )
    if thread.memory_since:
        messages = messages.filter(created_at__gte=thread.memory_since)
    enabled = conversation.bot.settings_json.get("memory_enabled", True)
    from apps.ai_core.inbox_runtime import inbound_binding
    binding = inbound_binding()
    batch_ids = binding.get("batch_message_ids", []) if binding and binding["conversation_id"] == conversation.pk else []
    # OCR stays with staff. With the voice switch enabled, transcripts can give
    # context to follow-up messages just like other customer utterances.
    allowed_media = Q(payload_json__inbound_media__isnull=True)
    if conversation.bot.settings_json.get("supports_audio_messages") is True:
        allowed_media |= Q(direction="inbound", payload_json__inbound_media__kind="audio",
                           payload_json__inbound_media__status="ready")
    messages = messages.filter(allowed_media)

    def customer_text(message):
        media = (message.payload_json or {}).get("inbound_media") or {}
        return media.get("text", "") if media else message.text
    if not enabled:
        messages = messages.filter(direction=BotMessage.Directions.INBOUND)
        limit = max(1, len(batch_ids))
    # Only delivered outgoing messages can establish what the customer saw.
    # Old generated knowledge is excluded when its access/source version changes.
    messages = messages.filter(Q(direction=BotMessage.Directions.INBOUND) | Q(
        direction=BotMessage.Directions.OUTBOUND, status=BotMessage.Statuses.SENT,
        payload_json__memory_access_fingerprint=fingerprint))
    recent = list(messages.order_by("-created_at", "-id")[:limit])
    if not query:
        query = next((customer_text(message) for message in recent if message.direction == BotMessage.Directions.INBOUND), "")
    recalled = list(_search(messages.exclude(pk__in=[message.pk for message in recent]), query, ("text",)).order_by("-created_at", "-id")[:6]) if enabled else []
    # Preserve the first customer-provided contact/intent as a cited historical
    # extract; it cannot overwrite current CRM contact details.
    older = list(messages.filter(direction=BotMessage.Directions.INBOUND).exclude(
        pk__in=[message.pk for message in recent + recalled]).order_by("created_at", "id")[:12]) if enabled else []
    summary = [{"source_id": f"MESSAGE-{message.pk}", "text": customer_text(message)[:240],
                "created_at": message.created_at.isoformat(), "authority": "customer_statement"} for message in older]
    _store_summary(thread, summary, fingerprint)
    selected = sorted(recent + recalled, key=lambda message: (message.created_at, message.pk))
    if batch_ids:
        group = list(messages.filter(pk__in=batch_ids, direction=BotMessage.Directions.INBOUND).order_by("created_at", "pk"))
        if group:
            # A burst is one current request even when long-term memory is disabled.
            combined = group[-1]
            combined.text = "\n".join(customer_text(item)[:2000] for item in group)
            combined.payload_json = {}
            selected = [item for item in selected if item.pk not in batch_ids] + [combined]
    pending = {}
    booking = (conversation.metadata_json or {}).get("auto_booking") or {}
    if booking.get("offer_message_id") and any(message.pk == booking["offer_message_id"] for message in selected):
        pending = {key: booking[key] for key in ("status", "offered_slots", "offered_at") if key in booking}
    return {"messages": [{"id": message.pk, "direction": message.direction, "text": customer_text(message)[-24000:] if message.pk in batch_ids else customer_text(message)[:2000],
                           "status": message.status, "created_at": message.created_at.isoformat()} for message in selected],
            "summary": summary, "pending": pending, "access_fingerprint": fingerprint,
            "authority": INBOX_MEMORY_AUTHORITY}
