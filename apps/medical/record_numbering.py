"""Clinic-wide numbering. All writers hold Business.select_for_update until commit."""

from django.conf import settings
from django.db import connection

from apps.core.domain_errors import InvalidTransition
from .models import DentalMedicalRecord, DentalRecordReservation


def numbering_available():
    # A shared local runserver reloads Python even before the owner applies migrations.
    # Keep its existing manual workflow until the table exists. Never downgrade production.
    if settings.ENVIRONMENT in ("local", "development"):
        return DentalRecordReservation._meta.db_table in connection.introspection.table_names()
    return True


def pending_number(*, patient):
    return DentalRecordReservation.objects.filter(
        business_id=patient.business_id, patient=patient, record__isnull=True,
    ).values_list("number", flat=True).first()


def reserve_number(*, patient, actor):
    # The indexed, permanent ledger is also the counter. No read of Client.id, no
    # per-branch reset. Imported/archived cards can occupy gaps in this namespace.
    ledger = DentalRecordReservation.objects.filter(business_id=patient.business_id)
    last = ledger.order_by("-sequence").values_list("sequence", flat=True).first() or 0
    existing = DentalMedicalRecord.objects.filter(business_id=patient.business_id)
    while True:
        candidates = {f"МК-{n:06d}": n for n in range(last + 1, last + 65)}
        taken = set(existing.filter(number__in=candidates).values_list("number", flat=True))
        for number, sequence in candidates.items():
            if number not in taken:
                return ledger.create(business_id=patient.business_id, patient=patient, sequence=sequence,
                                     number=number, reserved_by=actor)
        last += len(candidates)


def resolve_number(*, patient, actor, requested):
    """Return the final chart number and any allocation to close with this chart."""
    if not numbering_available():
        if requested is None:
            raise InvalidTransition("Medical record numbering is not available yet.")
        return requested, None

    ledger = DentalRecordReservation.objects.filter(business_id=patient.business_id)
    pending = ledger.filter(patient=patient, record__isnull=True).first()
    if requested is None:
        pending = pending or reserve_number(patient=patient, actor=actor)
        return pending.number, pending

    # A retained external number may replace this patient's pending allocation,
    # but can never consume another reservation or recycle a superseded number.
    if not pending or pending.number != requested:
        if ledger.filter(number=requested).exists():
            raise InvalidTransition("This local medical record number is unavailable.")
    return requested, pending
