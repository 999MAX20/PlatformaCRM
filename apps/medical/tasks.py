import logging
from celery import shared_task
from django.conf import settings
from django.db.models import Q
from django.utils import timezone

from .models import ReceptionBookingRequest
from .egov_signing import _enabled, refresh_egov_result
from .egov_signing_models import MedicalEgovSigningAttempt
from .reception_notifications import escalate_reception_request


@shared_task(name="medical.escalate_reception")
def escalate_reception(*, limit=100, after_id=0):
    rows = list(ReceptionBookingRequest.objects.filter(pk__gt=after_id, state__in=["new", "pending"],
        assignee__isnull=True, acceptance_due_at__lte=timezone.now()).order_by("pk").values_list("pk", flat=True)[:limit + 1])
    for identifier in rows[:limit]:
        try: escalate_reception_request(identifier)
        except Exception:
            logging.getLogger(__name__).exception("reception.escalation_failed", extra={"request_pk": identifier})
    if len(rows) > limit:
        escalate_reception.apply_async(kwargs={"limit": limit, "after_id": rows[limit - 1]})
    return len(rows[:limit])


@shared_task(name="medical.refresh_egov_signatures", expires=12)
def refresh_egov_signatures():
    business_id = settings.MEDICAL_EGOV_PILOT_BUSINESS_ID
    if not _enabled(business_id):
        return 0
    now = timezone.now()
    due = MedicalEgovSigningAttempt.objects.filter(
        state=MedicalEgovSigningAttempt.State.PENDING, expires_at__gt=now,
        token_hash__isnull=False, artifact__version__document__business_id=business_id,
    ).filter(Q(next_check_at__isnull=True) | Q(next_check_at__lte=now))
    return sum(refresh_egov_result(identifier) for identifier in
               list(due.order_by("next_check_at", "pk").values_list("pk", flat=True)[:5]))
