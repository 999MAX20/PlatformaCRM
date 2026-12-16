"""Conversation identity and memory visibility, separate from model decisions."""
import hashlib
import json

from django.contrib.auth import get_user_model
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError

from apps.ai_core.agent_runtime import bind_agent, bind_thread
from apps.ai_core.knowledge import agent_knowledge, available_agent
from apps.ai_core.models import AgentConversation
from apps.ai_core.workflows import assert_workflow_enabled
from apps.bots.models import Bot
from apps.businesses.access import Actions, Resources, assert_can, can, team_user_ids_for
from apps.businesses.models import Business, BusinessMember
from apps.businesses.capabilities import assert_resource_enabled, default_capabilities
from apps.core.domain_errors import ModuleDisabled


def staff_agent(*, business, agent_id, user, write=False):
    if not user or not get_user_model().objects.filter(pk=user.pk, is_active=True).exists():
        raise PermissionDenied("Your account is unavailable.")
    if not (can(user, business, Resources.AI_ASSISTANT, Actions.SUGGEST if write else Actions.VIEW).allowed
            or can(user, business, Resources.AI_ANALYST, Actions.VIEW).allowed):
        raise PermissionDenied("Your role cannot access agent conversations.")
    agent = available_agent(business=business, agent_id=agent_id)
    if agent.scenario != Bot.Scenarios.CRM:
        raise PermissionDenied("Employee conversations require a CRM agent.")
    return agent


def staff_conversations(*, business, agent_id, user):
    agent = staff_agent(business=business, agent_id=agent_id, user=user)
    return AgentConversation.objects.filter(business=business, agent=agent, owner=user, kind=AgentConversation.Kinds.STAFF)


def staff_conversation(*, conversation_id, user, lock=False, write=False):
    query = AgentConversation.objects.select_related("business", "agent", "owner")
    if lock:
        query = query.select_for_update(of=("self",))
    thread = query.filter(pk=conversation_id, owner=user, kind__in=[AgentConversation.Kinds.STAFF, AgentConversation.Kinds.VOICE]).first()
    if thread is None:
        raise NotFound("Conversation is unavailable.")
    if thread.kind == AgentConversation.Kinds.VOICE:
        voice_access(business=thread.business, user=user)
    else:
        staff_agent(business=thread.business, agent_id=thread.agent_id, user=user, write=write)
    if write and thread.is_archived:
        raise ValidationError("Start a new conversation or restore this one.")
    return thread


def voice_access(*, business, user):
    if not user or not get_user_model().objects.filter(pk=user.pk, is_active=True).exists():
        raise PermissionDenied("Your account is unavailable.")
    if business.business_type == Business.BusinessTypes.DENTISTRY:
        assert_resource_enabled(business, Resources.AI_ASSISTANT)
        if user.is_platform_user or not (
            Business.objects.filter(pk=business.pk, owner=user).exists()
            or BusinessMember.objects.filter(business=business, user=user, is_active=True).exists()
        ):
            raise PermissionDenied("No active access to this clinic.")
        return
    assert_can(user, business, Resources.AI_ASSISTANT, Actions.SUGGEST)


def can_use_private_dental_formy(thread, user):
    if (thread.kind != AgentConversation.Kinds.VOICE
            or thread.business.business_type != Business.BusinessTypes.DENTISTRY
            or thread.owner_id != user.pk):
        return False
    try:
        voice_access(business=thread.business, user=user)
    except (PermissionDenied, ModuleDisabled):
        return False
    return True


def assert_conversation_confirmation(thread, user, *, direct=False):
    if not direct and can_use_private_dental_formy(thread, user):
        return
    for action in (Actions.APPROVE, Actions.EXECUTE):
        assert_can(user, thread.business, Resources.AI_PIPELINE, action)


def create_voice_conversation(*, business, user):
    from apps.ai_core.agent_runtime import VOICE_RUNTIME
    voice_access(business=business, user=user)
    with bind_agent(VOICE_RUNTIME):
        assert_workflow_enabled(business, "employee")
    return AgentConversation.objects.create(business=business, owner=user, kind=AgentConversation.Kinds.VOICE)


def create_staff_conversation(*, business, agent_id, user, title="", mode="work"):
    agent = staff_agent(business=business, agent_id=agent_id, user=user, write=True)
    assert_can(user, business, Resources.AI_ANALYST if mode == "analytics" else Resources.AI_ASSISTANT,
               Actions.VIEW if mode == "analytics" else Actions.SUGGEST)
    with bind_agent(agent.pk):
        assert_workflow_enabled(business, "analyst" if mode == "analytics" else "employee")
    return AgentConversation.objects.create(business=business, agent=agent, owner=user,
                                           kind=AgentConversation.Kinds.STAFF, title=title[:120])


def inbox_memory_conversation(conversation):
    if not conversation.pk:
        return None  # Setup previews never create operational customer memory.
    if conversation.bot.business_id != conversation.business_id or conversation.bot.scenario != Bot.Scenarios.INBOX or conversation.bot.is_deleted:
        raise PermissionDenied("Customer memory is unavailable.")
    thread, _ = AgentConversation.objects.get_or_create(inbox_conversation=conversation,
        defaults={"business": conversation.business, "agent": conversation.bot, "kind": AgentConversation.Kinds.INBOX})
    if thread.business_id != conversation.business_id or thread.agent_id != conversation.bot_id or thread.owner_id is not None:
        raise PermissionDenied("Customer memory scope is invalid.")
    return thread


def memory_access_fingerprint(*, business, agent, user=None):
    """Only access/source changes invalidate memory; tone edits preserve continuity."""
    from apps.ai_core.models import AgentProfile
    profile = AgentProfile.objects.filter(business=business, bot=agent, is_active=True).order_by("-updated_at", "-id").first() if agent else None
    knowledge = list(agent_knowledge(business=business, agent=agent).filter(is_active=True).order_by("pk").values("id", "title", "content", "category")) if agent else []
    payload = {"business": business.pk, "agent": agent.pk if agent else "interface_voice", "user": getattr(user, "pk", None),
               "knowledge": knowledge, "sources": (profile.rules_json or {}).get("sources") if profile else [],
               "active_profile": profile.pk if profile else None,
               "analyst_enabled": (profile.rules_json or {}).get("analyst_enabled", True) if profile else False}
    if user is not None:
        # Snapshot authority inputs in bounded queries. Actual reads/actions
        # still use existing permission services, never this hash as a grant.
        membership = BusinessMember.objects.filter(business=business, user=user).values(
            "is_active", "crm_access").first()
        payload["membership"] = membership
        payload["owner"] = Business.objects.filter(pk=business.pk).values_list("owner_id", flat=True).first()
        if payload["owner"] != user.pk:
            from apps.branches.access import accessible_branches

            # Equal CRM totals do not prove that these are still the same permitted branches.
            payload["branches"] = list(accessible_branches(user, business).order_by("pk")
                                       .values_list("pk", "is_active", "archived_at"))
            payload["position"] = BusinessMember.objects.filter(business=business, user=user).values(
                "role", "staff_position").first()
        payload["account"] = get_user_model().objects.filter(pk=user.pk).values("is_active", "role", "is_staff", "is_superuser").first()
        payload["team"] = sorted(team_user_ids_for(user, business))
        payload["capabilities"] = {**default_capabilities(business.business_type),
                                   **dict(business.capabilities.values_list("module_key", "is_enabled"))}
    return hashlib.sha256(json.dumps(payload, sort_keys=True, ensure_ascii=False, default=str).encode()).hexdigest()


def references_visible(*, thread, user, references):
    from apps.ai_core.crm_tools import ENTITIES, scoped_entities, target_for_command
    from apps.core.domain_errors import ModuleDisabled
    groups = {}
    for ref in references:
        entity, pk = ref.get("entity"), ref.get("id")
        if entity not in ENTITIES or type(pk) is not int or pk <= 0:
            return False
        groups.setdefault(entity, set()).add(pk)
    with bind_thread(thread):
        for entity, ids in groups.items():
            try:
                if thread.kind == "voice" and entity == "leads":
                    for pk in ids:
                        target_for_command(thread.business, user, entity, pk, local_voice_lead=True)
                    continue
                rows = scoped_entities(thread.business, user, entity, include_archived=True)
                if set(rows.filter(pk__in=ids).values_list("pk", flat=True)) != ids:
                    return False
            except (PermissionDenied, ModuleDisabled):
                return False
    return True
