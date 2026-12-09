"""Read the known CRM cash activity alongside, independently of the forecast."""
from collections import Counter
from zoneinfo import ZoneInfo

from django.utils import timezone

from apps.analytics.manual_finance import can_view_manual_accruals
from apps.core.idempotency import canonical_request_hash

from .cashflow_report import confirmed_cashflow


def confirmed_budget_cash(business, actor, draft):
    today = timezone.localdate(timezone=ZoneInfo(business.timezone))
    end = min(today, draft.ends_on)
    rows = []
    if not can_view_manual_accruals(business, actor):
        activity = {"state": "access_limited"}
    elif draft.starts_on > end:
        activity = {"state": "future"}
    else:
        period = {"start": draft.starts_on.isoformat(), "end": end.isoformat()}
        cashflow = confirmed_cashflow(business, start=draft.starts_on, end=end, branch=draft.scenario.branch_id,
                                     method=None, group_by="day")
        if cashflow["state"] == "too_many":
            activity = period | {"state": "too_many", "limit": cashflow["limit"]}
        elif not cashflow["rows"]:
            activity = period | {"state": "empty"}
        else:
            rows = cashflow["rows"]
            activity = period | {"state": "ready", "count": len(rows)}
            activity.update({key: cashflow["totals"][key] for key in ("receipts", "refunds", "net")})
            counts = Counter(row["group"] for row in rows)
            activity["days"] = [
                {"day": group["date"], "count": counts[group["date"]],
                 **{key: group[key] for key in ("receipts", "refunds", "net")}}
                for group in cashflow["groups"]
            ]
    revision = canonical_request_hash([business.pk, draft.scenario_id, draft.revision, activity, rows])
    return activity | {"revision": revision}
