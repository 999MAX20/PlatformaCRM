from django.db import transaction

from apps.bots.models import BotMessage
from apps.businesses.access import Actions, Resources, can
from apps.businesses.models import Business
from apps.onboarding.models import FormyProgress
from apps.scheduling.models import Appointment

VERSION = 1
STEPS = ("overview", "hours", "services", "team", "booking", "inbox", "done")
LESSONS = ("home", "calendar", "records", "patients", "patient", "visit", "tasks", "inbox", "agents", "settings", "documents", "services", "hours", "team", "booking", "assistant")


def queue_formy_welcome(business, user):
    if business.business_type == Business.BusinessTypes.DENTISTRY:
        FormyProgress.objects.get_or_create(
            business=business, user=user, version=VERSION, defaults={"welcome_pending": True},
        )


def read_progress(business, user):
    return FormyProgress.objects.filter(business=business, user=user, version=VERSION).first()


def observe_setup(business, user):
    if business.owner_id != user.id:
        return None
    booking = can(user, business, Resources.APPOINTMENTS, Actions.VIEW).allowed
    inbox = can(user, business, Resources.CONVERSATIONS, Actions.VIEW).allowed
    agent = inbox and can(user, business, Resources.AI_AUTOMATION, Actions.VIEW).allowed
    messages = BotMessage.objects.filter(conversation__business=business, conversation__is_archived=False)
    return {
        "booking": business.appointments.filter(is_archived=False).exclude(status=Appointment.Statuses.CANCELLED).exists() if booking else None,
        "inbox": messages.filter(direction=BotMessage.Directions.INBOUND, sender_type=BotMessage.SenderTypes.CLIENT)
            .exclude(external_message_id="").exists() if inbox else None,
        "agent": messages.filter(direction=BotMessage.Directions.OUTBOUND, sender_type=BotMessage.SenderTypes.AI,
            status__in=[BotMessage.Statuses.ACCEPTED, BotMessage.Statuses.SENT]).exists() if agent else None,
    }


@transaction.atomic
def update_progress(business, user, values):
    row, _ = FormyProgress.objects.select_for_update().get_or_create(business=business, user=user, version=VERSION)
    if values.get("dismiss_welcome"):
        row.welcome_pending = False
    if "step" in values:
        row.step = values["step"]
    if "lesson" in values and values["lesson"] not in row.lessons:
        row.lessons = [*row.lessons, values["lesson"]]
    row.save(update_fields=("welcome_pending", "step", "lessons"))
    return row
