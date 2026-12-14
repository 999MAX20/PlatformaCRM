"""Read-only projections of the existing financial registers for the accounting workspace."""
from zoneinfo import ZoneInfo

from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.analytics.workspace import workspace_period
from apps.branches.models import Branch
from apps.core.idempotency import canonical_request_hash

from .balance_register import confirmed_balances
from .cashflow_report import confirmed_cashflow
from .journal_report import confirmed_journal


# Keep the register's financial references without disclosing names, notes,
# medical records, contact details or access to the patient directory.
MOVEMENT = ("id", "posting_date", "source_date", "branch", "kind", "amount")
BALANCE = ("id", "posting_date", "source_date", "branch", "client", "source_fact",
           "principal", "applied", "reversed", "balance", "issue")
FIELDS = {
    "cashflow": (*MOVEMENT, "method", "payment", "expense"),
    "journal": (*MOVEMENT, "source", "source_id"),
    "receivables": BALANCE,
    "advances": BALANCE,
}


def accounting_snapshot(business, filters):
    """Caller has already checked the active clinic-wide accounting grant."""
    if business.financial_source_mode != "manual":
        raise PermissionDenied("Manual financial reporting is required.")
    branches = list(Branch.objects.filter(business=business).order_by("name", "pk").values("id", "name"))
    branch = filters.get("branch_id")
    if branch is not None and not any(item["id"] == branch for item in branches):
        raise ValidationError({"branch_id": "Select a branch of this clinic."})
    report, end = filters["report"], filters["end"]
    if not 2 <= end.year <= 9998 or end > timezone.localdate(timezone=ZoneInfo(business.timezone)):
        raise ValidationError({"end": "Select a date through today in the clinic timezone."})
    if report in ("receivables", "advances"):
        result = confirmed_balances(business, day=end, branch=branch, register=report, client=filters.get("client"))
    else:
        start, end = workspace_period(business, filters)
        if report == "journal":
            result = confirmed_journal(business, start=start, end=end, branch=branch, kind=filters.get("kind"), fact=None)
        else:
            result = confirmed_cashflow(business, start=start, end=end, branch=branch,
                                        method=filters.get("method"), group_by="day")
    if result["state"] != "ready":
        return {"state": "too_many", "limit": result["limit"], "branches": branches}

    rows = [{key: row.get(key) for key in FIELDS[report]} for row in result["rows"]]
    snapshot = {
        "state": "ready", "business": business.pk, "currency": business.currency, "timezone": business.timezone,
        "filters": {key: value.isoformat() if key in ("start", "end") else value for key, value in filters.items()},
        "branches": branches, "count": len(rows), "rows": rows, "coverage": result["coverage"],
    }
    if report == "cashflow":
        snapshot["totals"] = {"expenses": "0.00", **result["totals"]}
    elif report != "journal":
        snapshot.update(total=result["total"], unknown_count=result["unknown_count"])
    snapshot["revision"] = canonical_request_hash(snapshot)
    return snapshot
