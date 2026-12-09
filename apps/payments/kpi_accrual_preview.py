"""Calculate a remuneration example for one saved draft without creating amounts payable."""
from collections import defaultdict
from decimal import Decimal

from django.db.models import Exists, OuterRef

from .kpi_attribution_models import KPIAttributionRevision, KPIAttributionShare
from .kpi_preview import allocate_preview_reward
from .personal_kpi import ROW_LIMIT, attributed_fact_query


def draft_accrual_preview(business, draft, *, start, end, branches, member=None):
    if (draft.branch_id is None and draft.branch_name) or (draft.performer_id is None and draft.performer_name):
        return {"state": "unavailable_scope"}
    if draft.branch_id is not None:
        branches = branches.filter(pk=draft.branch_id)

    applicable_start = max(start, draft.starts_on)
    applicable_end = min(end, draft.ends_on) if draft.ends_on is not None else end
    empty = {"state": "ready", "rows": [], "preview_total": None, "confirmed_count": 0, "review_count": 0,
             "unattributed_count": 0}
    if applicable_start > applicable_end:
        return empty
    if member is not None and draft.performer_id not in (None, member):
        return empty
    selected_member = draft.performer_id if draft.performer_id is not None else member

    facts = attributed_fact_query(business, start=applicable_start, end=end, basis=draft.basis, branches=branches)
    facts = facts.filter(posting_day__lte=applicable_end)
    if selected_member is not None:
        member_shares = KPIAttributionShare.objects.filter(attribution_id=OuterRef("attribution_id"),
                                                          member_id=selected_member, member__business=business)
        facts = facts.filter(Exists(member_shares))
    facts = list(facts.order_by("posting_day", "pk").values(
        "id", "effective_date", "posting_day", "branch_id", "amount", "attribution_id",
    )[:ROW_LIMIT + 1])
    if len(facts) > ROW_LIMIT:
        return {"state": "too_many", "limit": ROW_LIMIT}

    confirmed = KPIAttributionRevision.States.CONFIRMED
    shares = KPIAttributionShare.objects.filter(attribution_id__in={fact["attribution_id"] for fact in facts},
        attribution__state=confirmed, member__business=business).select_related("attribution", "member__user")
    shares_by_revision = defaultdict(list)
    for share in shares:
        shares_by_revision[share.attribution_id].append(share)

    rows = []
    preview_total = Decimal("0.00")
    confirmed_count = review_count = unattributed_count = 0
    for fact in facts:
        revision_id = fact["attribution_id"]
        if revision_id is None:
            unattributed_count += 1
            continue
        fact_shares = {share.member_id: share for share in shares_by_revision[revision_id]}
        if sum(share.percent for share in fact_shares.values()) != Decimal("100.00"):
            review_count += 1
            continue
        _, amounts = allocate_preview_reward(fact["amount"], draft.rate,
                                             [{"member": pk, "percent": share.percent} for pk, share in fact_shares.items()])
        confirmed_count += 1
        for member_id, amount in amounts:
            if selected_member is not None and member_id != selected_member:
                continue
            share = fact_shares[member_id]
            rows.append({
                "fact": fact["id"], "source_date": fact["effective_date"].isoformat(),
                "posting_date": fact["posting_day"].isoformat(), "branch": fact["branch_id"],
                "attribution_version": share.attribution.revision, "member": member_id,
                "name": share.member.user.full_name or share.member.user.username, "share": format(share.percent, ".2f"),
                "basis_amount": format(fact["amount"] * share.percent / 100, "f"), "preview_amount": format(amount, ".2f"),
            })
            preview_total += amount
        if len(rows) > ROW_LIMIT:
            return {"state": "too_many", "limit": ROW_LIMIT}
    return empty | {"rows": rows, "preview_total": format(preview_total, ".2f") if rows else None,
                    "confirmed_count": confirmed_count, "review_count": review_count, "unattributed_count": unattributed_count}
