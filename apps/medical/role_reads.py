from django.db import transaction
from rest_framework.exceptions import NotFound, ValidationError

from apps.businesses.models import BusinessMember
from .models import MedicalRoleRevision
from .role_basis import read_role_reason
from .role_services import _identifier, _owner_context


def _page_inputs(after_id, limit, query):
    if after_id is not None:
        _identifier(after_id, "after_id")
    if type(limit) is not int or not 1 <= limit <= 50:
        raise ValidationError({"limit": "Select a page size from 1 to 50."})
    if not isinstance(query, str) or len(query) > 100:
        raise ValidationError({"query": "Provide at most 100 characters."})


def _page(rows, limit, project):
    rows = list(rows.order_by("pk")[:limit + 1])
    return {"results": [project(row) for row in rows[:limit]],
            "next_after_id": rows[limit - 1].pk if len(rows) > limit else None}


def _member(business, member_id):
    _identifier(member_id, "member_id")
    member = BusinessMember.objects.select_related("user").filter(business=business, pk=member_id).first()
    if member is None:
        raise NotFound()
    return member


@transaction.atomic
def read_medical_role_history(*, actor, business_id, member_id, after_id=None, limit=20):
    _, business = _owner_context(actor, business_id, require_module=False)
    _page_inputs(after_id, limit, "")
    member = _member(business, member_id)
    rows = MedicalRoleRevision.objects.filter(assignment__member=member,
        assignment__business_role__business=business).select_related("actor")
    if after_id is not None:
        rows = rows.filter(pk__gt=after_id)
    return _page(rows, limit, lambda row: {"id": row.pk, "revision": row.revision,
        "action": row.action, "actor_name": row.actor.full_name, "created_at": row.created_at,
        "reason": read_role_reason(row, business_id=business.pk)})
