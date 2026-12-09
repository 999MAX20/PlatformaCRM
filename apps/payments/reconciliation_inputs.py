from collections import defaultdict
from zoneinfo import ZoneInfo

from django.db import transaction
from django.db.models import Count, F, Q, Window
from django.db.models.functions import RowNumber
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.branches.access import accessible_branches
from apps.businesses.access import Actions, Resources, can
from apps.businesses.models import RolePermission
from apps.core.audit import write_actor_audit_log
from apps.core.domain_errors import IdempotencyConflict
from apps.core.models import AuditLog
from .posted_facts import posted_facts_until
from .reconciliation_models import ReconciliationInput
from .reconciliation_payloads import read_reconciliation_statement


SOURCE = "normalized_input"
REVIEW_ISSUES = ("no_candidate", "review_required", "ambiguous_candidates")
MAX_CANDIDATES_SHOWN = 8


def can_add_reconciliation_input(actor, business):
    from apps.analytics.manual_finance import can_view_manual_accruals

    manage = can(actor, business, Resources.PAYMENTS, Actions.MANAGE)
    return can_view_manual_accruals(business, actor) and manage.allowed and manage.scope == RolePermission.Scopes.BUSINESS


@transaction.atomic
def add_reconciliation_input(*, actor, business, branch_id, reference, source_date, kind, amount):
    branch = _intake_branch(actor, business, branch_id)
    return _add_input(actor=actor, business=business, branch=branch, reference=reference,
                      source_date=source_date, kind=kind, amount=amount, origin=ReconciliationInput.Origins.MANUAL)


def import_reconciliation_statement(*, actor, business, branch_id, statement):
    branch = _intake_branch(actor, business, branch_id)
    rows = read_reconciliation_statement(statement)
    with transaction.atomic():
        business.refresh_from_db(fields=["business_type", "currency", "financial_source_mode", "timezone"])
        branch = _intake_branch(actor, business, branch.pk)
        results = [_add_input(actor=actor, business=business, branch=branch,
                              origin=ReconciliationInput.Origins.STATEMENT_CSV, **row) for row in rows]
    return {"created": sum(created for _, created in results), "row_count": len(results)}


def _intake_branch(actor, business, branch_id):
    if not can_add_reconciliation_input(actor, business):
        raise PermissionDenied("Financial reconciliation management is required.")
    branch = accessible_branches(actor, business, active_only=True).filter(pk=branch_id).first()
    if branch is None:
        raise ValidationError({"branch": "Select an available active branch."})
    return branch


def _add_input(*, actor, business, branch, reference, source_date, kind, amount, origin):
    if source_date.year < 2 or source_date > timezone.localdate(timezone=ZoneInfo(business.timezone)):
        raise ValidationError({"source_date": "Use a valid source date through today in the business timezone."})

    values = {"source_date": source_date, "kind": kind, "amount": amount}
    row, created = ReconciliationInput.objects.get_or_create(
        branch=branch, origin=origin, reference=reference, defaults={**values, "submitted_by": actor},
    )
    if not created and any(getattr(row, key) != value for key, value in values.items()):
        raise IdempotencyConflict("This reference already exists for a different review input in this branch.")
    if created:
        write_actor_audit_log(actor=actor, business=business, instance=row, action=AuditLog.Actions.CREATE,
                              metadata={"kind": "reconciliation_input", "branch_id": branch.pk, "origin": origin})
    return row, created


def normalized_reconciliation_rows(business, *, start, end, branch_id, limit):
    selection = ReconciliationInput.objects.filter(branch__business=business, source_date__range=(start, end))
    if branch_id is not None:
        selection = selection.filter(branch_id=branch_id)
    count = selection.count()
    inputs = list(selection.select_related("branch").order_by("source_date", "pk")[:limit])
    candidates = _candidates_by_input(business, end, inputs) if inputs else {}
    rows = []
    for item in inputs:
        key = (item.branch_id, item.source_date, item.kind, item.amount)
        candidate_count, ids = candidates.get(key, (0, []))
        issue = "ambiguous_candidates" if candidate_count > 1 else "review_required" if candidate_count else "no_candidate"
        rows.append({
            "section": SOURCE, "issue": issue, "source_id": item.pk, "fact_id": None,
            "branch": item.branch.name, "occurred_at": item.source_date.isoformat(),
            "expected": format(item.amount, ".2f"), "recorded": None, "difference": None,
            "reference": item.reference, "input_kind": item.kind, "input_origin": item.origin,
            "candidate_count": candidate_count, "candidate_payments": ids,
        })
    return count, rows


def _candidates_by_input(business, end, inputs):
    requested = {(item.branch_id, item.source_date, item.kind, item.amount) for item in inputs}
    partition = [F(field) for field in ("branch_id", "effective_date", "kind", "amount")]
    condition = Q(pk__in=[])
    for branch_id, day, kind, amount in requested:
        condition |= Q(branch_id=branch_id, effective_date=day, kind=kind, amount=amount)
    limited = posted_facts_until(business, end).filter(condition,
        payment__business=business, payment__client__business=business, payment__source="manual",
        payment__currency="KZT", payment__kind=F("kind"), payment__amount=F("amount"),
    ).annotate(
        candidate_count=Window(Count("pk"), partition_by=partition),
        candidate_position=Window(RowNumber(), partition_by=partition, order_by=F("payment_id").asc()),
    ).filter(candidate_position__lte=MAX_CANDIDATES_SHOWN).order_by("payment_id")
    ids, counts = defaultdict(list), {}
    for branch_id, day, kind, amount, payment_id, count in limited.values_list(
        "branch_id", "effective_date", "kind", "amount", "payment_id", "candidate_count",
    ):
        key = (branch_id, day, kind, amount)
        ids[key].append(payment_id)
        counts[key] = count
    return {key: (counts[key], payments) for key, payments in ids.items()}
