"""Aggregate confirmed KPI bases by team membership, without calculating awards."""
from decimal import Decimal

from django.db.models import Exists, OuterRef

from .kpi_attribution_models import KPIAttributionRevision, KPIAttributionShare
from .personal_kpi import ROW_LIMIT, attributed_fact_query


def team_kpi(business, *, start, end, basis, branches, members=None):
    facts = attributed_fact_query(business, start=start, end=end, basis=basis, branches=branches)
    shares = KPIAttributionShare.objects.filter(member__business=business)
    if members is not None:
        shares = shares.filter(member__in=members)
        facts = facts.filter(Exists(shares.filter(attribution_id=OuterRef("attribution_id"))))
    selected = list(facts.order_by("pk").values("attribution_id", "amount")[:ROW_LIMIT + 1])
    if len(selected) > ROW_LIMIT:
        return {"state": "too_many", "limit": ROW_LIMIT}
    amounts = {fact["attribution_id"]: fact["amount"] for fact in selected if fact["attribution_id"] is not None}
    confirmed_revisions = set(KPIAttributionRevision.objects.filter(pk__in=amounts,
        state=KPIAttributionRevision.States.CONFIRMED).values_list("pk", flat=True))
    counted = set()
    reports = {}
    total = Decimal("0.00")
    for share in shares.filter(attribution_id__in=amounts).select_related("member__user"):
        item = reports.setdefault(share.member_id, {
            "member": share.member_id, "name": share.member.user.full_name or share.member.user.username,
            "basis_amount": Decimal("0.00"), "confirmed_count": 0, "review_count": 0,
        })
        if share.attribution_id in confirmed_revisions:
            amount = amounts[share.attribution_id] * share.percent / Decimal("100")
            item["basis_amount"] += amount
            item["confirmed_count"] += 1
            total += amount
            counted.add(share.attribution_id)
        else:
            item["review_count"] += 1
    rows = sorted(reports.values(), key=lambda row: (row["name"].casefold(), row["member"]))
    for row in rows:
        row["basis_amount"] = format(row["basis_amount"], "f") if row["confirmed_count"] else None
    return {
        "state": "ready", "rows": rows, "basis_total": format(total, "f") if counted else None,
        "confirmed_count": len(counted), "review_count": len(amounts) - len(counted),
        "unattributed_count": len(selected) - len(amounts),
    }
