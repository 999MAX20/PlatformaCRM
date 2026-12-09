"""Presentation preferences for optional finance workspaces."""
from django.db import transaction

from apps.businesses.capabilities import PAYROLL_VISIBILITY_PREFERENCE
from apps.businesses.models import Business, BusinessCapability
from apps.core.audit import write_actor_audit_log
from apps.core.domain_errors import InvalidTransition
from apps.core.models import AuditLog


def payroll_visibility(business):
    row = BusinessCapability.objects.filter(business=business, module_key=PAYROLL_VISIBILITY_PREFERENCE).first()
    return _visibility_data(row)


def _visibility_data(row):
    return {"visible": row.is_enabled if row else True, "revision": row.updated_at.isoformat() if row else None}


@transaction.atomic
def save_payroll_visibility(actor, business, *, visible, revision):
    Business.objects.select_for_update(no_key=True).get(pk=business.pk)
    row = BusinessCapability.objects.filter(business=business, module_key=PAYROLL_VISIBILITY_PREFERENCE).first()
    current = _visibility_data(row)
    if revision != (row.updated_at if row else None):
        raise InvalidTransition("Refresh the finance preferences before changing visibility.")
    if visible == current["visible"]:
        return current
    if row is None:
        row = BusinessCapability.objects.create(
            business=business, module_key=PAYROLL_VISIBILITY_PREFERENCE, is_enabled=visible, configured_by=actor,
        )
    else:
        row.is_enabled = visible
        row.configured_by = actor
        row.save(update_fields=["is_enabled", "configured_by", "updated_at"])
    write_actor_audit_log(actor=actor, business=business, instance=row, action=AuditLog.Actions.UPDATE,
        metadata={"kind": PAYROLL_VISIBILITY_PREFERENCE, "previous_visible": current["visible"], "visible": visible})
    return _visibility_data(row)
