"""Report the member's confirmed shares without calculating rewards."""
from decimal import Decimal

from django.db.models import Exists, OuterRef, Subquery

from apps.branches.access import accessible_branches

from .kpi_attribution_models import KPIAttributionRevision, KPIAttributionShare
from .kpi_preview import BASES
from .models import FinancialEvent
from .posted_facts import posted_facts_until, snapshot_cutoff


ROW_LIMIT = 2000
STATUSES = KPIAttributionRevision.States
KINDS = FinancialEvent.Kinds


def attributed_fact_query(business, *, start, end, basis, branches):
    posted = posted_facts_until(business, end)
    facts = posted.filter(kind__in=BASES[basis], posting_day__gte=start, branch__in=branches)
    if basis == "rendered":
        reversals = posted.filter(kind=KINDS.PLAN_CHARGE_REVERSED, reverses_charge_id=OuterRef("pk"))
    else:
        reversals = posted.filter(kind=KINDS.ALLOCATION_REVERSED, allocation__reversal_of_id=OuterRef("allocation_id"))
    latest = KPIAttributionRevision.objects.filter(event_id=OuterRef("pk"), basis=basis,
                                                   recorded_at__lt=snapshot_cutoff(business, end)).values("pk")[:1]
    return facts.filter(~Exists(reversals)).annotate(attribution_id=Subquery(latest))


def personal_kpi(member, *, start, end, basis):
    business = member.business
    branches = accessible_branches(member.user, business)
    facts = attributed_fact_query(business, start=start, end=end, basis=basis, branches=branches)
    member_share = KPIAttributionShare.objects.filter(member=member, attribution_id=OuterRef("attribution_id"))
    matched = facts.filter(Exists(member_share))
    rows = list(matched.order_by("-posting_day", "-pk").values(
        "id", "posting_day", "amount", "branch_id", "attribution_id",
    )[:ROW_LIMIT + 1])
    if len(rows) > ROW_LIMIT:
        return {"state": "too_many", "limit": ROW_LIMIT}
    by_revision = {
        share.attribution_id: share for share in KPIAttributionShare.objects.filter(
            member=member, attribution_id__in=[row["attribution_id"] for row in rows],
        ).select_related("attribution")
    }
    included = []
    review_count = 0
    total = Decimal("0.00")
    for row in rows:
        share = by_revision[row["attribution_id"]]
        if share.attribution.state != STATUSES.CONFIRMED:
            review_count += 1
            continue
        value = row["amount"] * share.percent / Decimal("100")
        total += value
        included.append({"fact": row["id"], "posting_date": row["posting_day"].isoformat(), "branch": row["branch_id"],
                         "share": format(share.percent, ".2f"), "basis_amount": format(value, "f")})
    return {"state": "ready", "rows": included, "confirmed_count": len(included), "review_count": review_count,
            "basis_total": format(total, "f") if included else None}
