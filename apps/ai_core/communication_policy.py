import re

from django.contrib.auth import get_user_model
from django.db import transaction
from rest_framework.exceptions import PermissionDenied

from apps.accounts.mfa import validate_step_up_token
from apps.ai_core.models import AICommunicationPolicy
from apps.core.audit import write_actor_audit_log
from apps.core.domain_errors import DomainAPIException
from apps.core.models import AuditLog
from apps.core.permissions import is_platform_admin


FIELDS = ("formal_russian", "inbox_helpful_style", "formy_helpful_style", "inbox_price_next_step")
FORMAL_WORDS = re.compile(r"\b(?:вы|вас|вам|вами|ваш(?:а|е|и|его|ему|ей|им|их|ими|ем|у)?)\b")
PROSE = re.compile(r"(https?://[^\s<>]+|`[^`]*`|«[^»]*»)")


class PolicyConflict(DomainAPIException):
    status_code = 409
    default_detail = "The system rules changed. Reload before saving."
    error_code = default_code = "request_conflict"
    category = "conflict"


def communication_policy():
    return AICommunicationPolicy.objects.filter(pk=1).first() or AICommunicationPolicy()


@transaction.atomic
def update_policy(*, actor, mfa_token, expected_revision, changes):
    actor = get_user_model().objects.select_for_update().filter(pk=actor.pk, is_active=True).first()
    if not is_platform_admin(actor):
        raise PermissionDenied()
    validate_step_up_token(actor, mfa_token)
    policy, _ = AICommunicationPolicy.objects.select_for_update().get_or_create(pk=1)
    if policy.revision != expected_revision:
        raise PolicyConflict()
    changed = {key: changes[key] for key in FIELDS if getattr(policy, key) != changes[key]}
    if changed:
        previous = {key: getattr(policy, key) for key in changed}
        for key, value in changed.items():
            setattr(policy, key, value)
        policy.revision += 1
        policy.save(update_fields=[*changed, "revision", "updated_at"])
        write_actor_audit_log(actor=actor, action=AuditLog.Actions.UPDATE, instance=policy, metadata={
            "kind": "ai_communication_policy", "revision": policy.revision,
            "previous": previous, "changes": changed, "risk_level": AuditLog.RiskLevels.HIGH,
        })
    return policy


def style_instruction(policy, *, surface, language):
    rules = []
    if policy.formal_russian and language == "ru":
        rules.append("Address one interlocutor formally with capitalized Russian Вы, Вам, Вас, Ваш and inflected forms.")
    if surface in {"inbox", "preview"} and policy.inbox_helpful_style:
        rules.append("Sound like an attentive business administrator. Answer the actual question first, avoid repeated greetings or sales pressure, and use at most one relevant next step.")
        if not policy.inbox_price_next_step:
            rules.append("Do not add a booking question without booking intent.")
    if surface == "formy" and policy.formy_helpful_style:
        rules.append("Speak as an internal assistant to a colleague. Give the result first, offer a relevant permitted screen or next action when useful, and distinguish proposals from completed actions.")
    return " ".join(rules)


def apply_formal_address(text, *, policy=None):
    if not text or not (policy or communication_policy()).formal_russian:
        return text
    return "".join(part if index % 2 else FORMAL_WORDS.sub(lambda match: match[0].capitalize(), part)
                   for index, part in enumerate(PROSE.split(text)))
