"""Only the test dialogue's safety state is carried across requests."""
from django.core import signing
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from apps.bots.safety_policy import safety_policy
from apps.bots.safety_state import message_admission, reserve_call_state


SALT = "agent-preview-dialogue"


class PreviewState:
    def __init__(self, conversation, user, token):
        self.scope = [conversation.business_id, conversation.bot_id, getattr(user, "pk", None)]
        self.policy = safety_policy(conversation.bot)
        self.state = {}
        self.sequence = 0
        self.handoff = False
        self.handoff_offer = None
        if token:
            try:
                data = signing.loads(token, salt=SALT, max_age=86400)
            except signing.BadSignature as exc:
                raise ValidationError({"session_token": "Start a new test dialogue."}) from exc
            if data["scope"] != self.scope:
                raise ValidationError({"session_token": "Start a new test dialogue."})
            self.state, self.sequence, self.handoff = data["state"], data["sequence"], data["handoff"]
            self.handoff_offer = data.get("handoff_offer")

    def admit(self, text):
        self.sequence += 1
        self.state, reason = message_admission(self.state, self.policy, text=text, identifier=self.sequence,
                                               now=timezone.now().timestamp())
        return reason

    def reserve_call(self, stage):
        updated = reserve_call_state(self.state, self.policy, stage=stage, now=timezone.now().timestamp())
        if updated is None:
            return False
        self.state = updated
        return True

    def token(self):
        return signing.dumps({"scope": self.scope, "state": self.state,
                              "sequence": self.sequence, "handoff": self.handoff,
                              "handoff_offer": self.handoff_offer}, salt=SALT, compress=True)
