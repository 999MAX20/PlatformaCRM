"""Clinical actions are individual employee grants, never grants from a template."""

from rest_framework.exceptions import ValidationError

from .models import Business, StaffPosition


CLINICAL_ACTIONS = {
    "medical_patients": ("view", "create", "update", "approve"),
    "medical_records": ("view", "create", "update", "manage", "supervise"),
    "medical_documents": ("view", "create", "update", "approve", "sign", "issue", "export", "print_ready"),
    "medical_prescriptions": ("view", "create", "update", "sign"),
    "medical_files": ("view", "create", "export"),
    "medical_participation": ("view", "create", "update", "approve", "manage"),
}
# Preserve the smaller area of a transferred grant until the director explicitly
# chooses to use the employee's whole branch selection. Never expose this as a cell.
BRANCH_LIMIT = "_clinical_limit"
ACCOUNTING = "cash_accounting_reports"

_ASSISTANT = {
    "medical_patients": ("view",),
    "medical_records": ("view", "create", "update"),
    "medical_documents": ("create", "update"),
    "medical_prescriptions": ("create", "update"),
    "medical_files": ("view", "create"),
}
_ADMINISTRATOR = {
    "medical_patients": CLINICAL_ACTIONS["medical_patients"],
    "medical_documents": ("issue", "print_ready"),
}


def allowed_for_position(position, resource, action):
    if resource == ACCOUNTING:
        return position == StaffPosition.ACCOUNTANT and action == "view"
    if position == StaffPosition.DOCTOR:
        return action in CLINICAL_ACTIONS.get(resource, ()) and action != "print_ready"
    limits = {StaffPosition.ASSISTANT: _ASSISTANT, StaffPosition.ADMINISTRATOR: _ADMINISTRATOR}
    return action in limits.get(position, {}).get(resource, ())


def position_for(member):
    # Existing FP14 employees can still have only the historical accountant label.
    if not member.staff_position and member.role == "accountant":
        return StaffPosition.ACCOUNTANT
    return member.staff_position


def clinical_branch_ids(grants):
    if BRANCH_LIMIT not in grants:
        return None
    limit = grants[BRANCH_LIMIT]
    ids = limit.get("branches") if isinstance(limit, dict) else None
    return ids if isinstance(ids, list) and all(type(i) is int and i > 0 for i in ids) else []


def grant_catalog():
    return [
        {"resource": resource, "action": action,
         "positions": [position for position in StaffPosition.values if allowed_for_position(position, resource, action)]}
        for resource, actions in {**CLINICAL_ACTIONS, ACCOUNTING: ("view",)}.items()
        for action in actions
    ]


def without_position_grants(grants):
    # A position change cannot turn a formerly harmless permission into a
    # supervisor, doctor, or accounting grant on the new job.
    return {k: v for k, v in grants.items() if k not in CLINICAL_ACTIONS and k != ACCOUNTING}


def can_read_colleague_charts(position, grants):
    return position == StaffPosition.DOCTOR and grants.get("medical_records", {}).get("view") in {"own", "team", "business"}


def validate_dental_grants(business, position, grants, colleagues=(), *, previous=None, previous_colleagues=()):
    clinical = set(grants).intersection(CLINICAL_ACTIONS)
    if business.business_type != Business.BusinessTypes.DENTISTRY:
        if clinical or position == StaffPosition.ACCOUNTANT:
            raise ValidationError({"staff_position": "Select a position available in this business."})
        return
    if position == StaffPosition.ACCOUNTANT and (set(grants) - {ACCOUNTING, BRANCH_LIMIT} or colleagues):
        raise ValidationError({"access_cells": "An accountant can only be granted the clinic accounting report."})
    for resource in clinical | ({ACCOUNTING} if ACCOUNTING in grants else set()):
        for action, scope in grants[resource].items():
            if not allowed_for_position(position, resource, action) or scope not in {"own", "team", "business"}:
                raise ValidationError({"access_cells": "This action is unavailable for the selected position."})
    charts = {row["member_id"] for row in colleagues or () if row.get("medical_records")}
    if charts and not can_read_colleague_charts(position, grants):
        raise ValidationError({"colleague_access": "A doctor's chart viewing permission is required."})
    new_charts = charts - {row["member_id"] for row in previous_colleagues or () if row.get("medical_records")}
    if ACCOUNTING in grants and grants[ACCOUNTING].get("view") != "business":
        raise ValidationError({"access_cells": "The accounting report covers one clinic."})
    supervision = grants.get("medical_records", {}).get("supervise")
    if supervision and supervision != "business":
        raise ValidationError({"access_cells": "Supervision must be explicitly granted for the clinic."})
    documents = grants.get("medical_documents", {})
    old = previous or {}
    old_documents = old.get("medical_documents", {})
    if documents.get("approve"):
        # Do not force an unrelated grant to edit an imported, incomplete set.
        # Newly enabling approval or revoking its prerequisites must be atomic.
        imported_without_view = (old_documents.get("approve") == documents["approve"]
                                 and not old_documents.get("view"))
        if not supervision or (not documents.get("view") and not imported_without_view):
            raise ValidationError({"access_cells": "Document approval requires supervision and document viewing."})
    # A disabled module must still allow an existing permission to be removed.
    # Reject additions on both invitation issue and acceptance, and reject
    # extending an imported branch limit while the module is unavailable.
    if clinical and (new_charts or BRANCH_LIMIT in old and BRANCH_LIMIT not in grants or any(
            old.get(resource, {}).get(action) != scope
            for resource in clinical for action, scope in grants[resource].items())):
        from .capabilities import assert_resource_enabled
        assert_resource_enabled(business, "medical_records")
