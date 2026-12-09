"""Keep salary proposals separate from payroll and payable amounts."""

from django.db import connection, transaction
from django.shortcuts import get_object_or_404
from rest_framework.exceptions import PermissionDenied

from apps.businesses.access import Actions, user_is_business_owner
from apps.businesses.models import Business, BusinessMember
from apps.core.audit import write_actor_audit_log
from apps.core.domain_errors import InvalidTransition
from apps.core.idempotency import CRMCommandResult
from apps.core.models import AuditLog

from .payroll_terms_models import PayrollFixedTermsDraft
from .selectors import payment_business


def payroll_terms_business(actor, business_id):
    business = payment_business(actor, business_id, Actions.MANAGE)
    if business.currency != "KZT" or not user_is_business_owner(actor, business):
        raise PermissionDenied("Business owner access and KZT are required.")
    return business


def employee_terms_member(business, member_number, *, for_update=False):
    members = BusinessMember.objects.select_for_update() if for_update else BusinessMember.objects.select_related("user")
    return get_object_or_404(members, business=business, pk=member_number)


def fixed_terms_available():
    return PayrollFixedTermsDraft._meta.db_table in connection.introspection.table_names()


def fixed_terms_on(business, member, day):
    return PayrollFixedTermsDraft.objects.filter(business=business, member_number=member.pk,
                                                 effective_on__lte=day).order_by("-effective_on", "-revision").first()


def draft_data(draft):
    return {
        "revision": draft.revision, "fixed_amount": format(draft.fixed_amount, ".2f"), "basis": draft.basis,
        "effective_on": draft.effective_on.isoformat(), "reason": draft.reason, "created_at": draft.created_at.isoformat(),
        "created_by": draft.created_by_id,
    }


def fixed_terms_history(business, member_number, *, before=None):
    terms = PayrollFixedTermsDraft.objects.filter(business=business, member_number=member_number)
    latest = terms.first()
    current = latest.revision if latest else 0
    terms = terms.filter(revision__lte=current)
    if before is not None:
        terms = terms.filter(revision__lt=before)
    page = list(terms[:51])
    return {"current_revision": current, "latest": draft_data(latest) if latest else None,
            "items": [draft_data(row) for row in page[:50]],
            "next": page[49].revision if len(page) > 50 else None}


@transaction.atomic
def save_fixed_terms_draft(actor, business, *, member_number, expected_revision, fixed_amount, basis, effective_on, reason):
    business = Business.objects.select_for_update().get(pk=business.pk)
    if not user_is_business_owner(actor, business):
        raise PermissionDenied("Business owner access is required.")
    member = employee_terms_member(business, member_number, for_update=True)
    if not member.is_active:
        raise InvalidTransition("The team membership is no longer active.")
    terms = PayrollFixedTermsDraft.objects.filter(business=business, member_number=member_number)
    current = terms.values_list("revision", flat=True).first() or 0
    if current != expected_revision:
        raise InvalidTransition("Review the current fixed terms draft before saving a version.")
    draft = PayrollFixedTermsDraft.objects.create(
        business=business, member=member, member_number=member_number, revision=current + 1,
        fixed_amount=fixed_amount, basis=basis, effective_on=effective_on, reason=reason, created_by=actor,
    )
    write_actor_audit_log(actor=actor, business=business, instance=draft, action=AuditLog.Actions.CREATE,
                          metadata={"kind": "payroll_fixed_terms_draft", "member": member_number, "revision": draft.revision})
    return CRMCommandResult(data=draft_data(draft), status_code=201, resource=draft)
