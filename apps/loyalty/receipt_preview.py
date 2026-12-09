"""Evaluate a draft rule against a confirmed receipt without recording points."""
from zoneinfo import ZoneInfo

from django.db.models import Q
from django.shortcuts import get_object_or_404
from django.utils import timezone

from apps.payments.models import FinancialEvent, Payment
from apps.payments.posted_facts import posted_facts_until

from .programs import estimate, owned_drafts


def _cash_facts(business, account):
    today = timezone.localdate(timezone=ZoneInfo(business.timezone))
    return posted_facts_until(business, today).filter(
        payment__business=business, payment__client_id=account.client_id, payment__client__business=business,
        payment__currency="KZT", payment__source="manual",
    ).filter(Q(branch__isnull=True) | Q(branch__business=business))


def _receipt_data(fact):
    return {"fact": fact.pk, "payment": fact.payment_id, "amount": format(fact.amount, ".2f"),
            "source_date": fact.effective_date.isoformat(), "posting_date": fact.posting_day.isoformat(),
            "branch": fact.branch_id}


def preview_receipts(business, account, *, fact_id=None, before=None):
    facts = _cash_facts(business, account)
    receipts = facts.filter(kind=FinancialEvent.Kinds.RECEIPT, payment__kind=Payment.Kinds.RECEIPT)
    header = {"account": account.pk, "revision": account.prepared_in_revision, "currency": business.currency}
    if fact_id is None:
        if before is not None:
            receipts = receipts.filter(pk__lt=before)
        rows = list(receipts.order_by("-pk")[:51])
        return header | {"state": "options", "items": [_receipt_data(fact) for fact in rows[:50]],
                         "next": rows[49].pk if len(rows) > 50 else None}

    fact = get_object_or_404(receipts.select_related("payment"), pk=fact_id)
    source = header | {"receipt": _receipt_data(fact)}
    if facts.filter(kind=FinancialEvent.Kinds.REFUND, payment__kind=Payment.Kinds.REFUND,
                    payment__original_id=fact.payment_id).exists():
        return source | {"state": "review_required", "reason": "refund", "points": None}
    if fact.payment.plan_id is not None or fact.payment.appointment_id is None:
        return source | {"state": "review_required", "reason": "unlinked_or_plan", "points": None}
    draft = get_object_or_404(owned_drafts(business), program=account.program, revision=account.prepared_in_revision)
    return source | estimate(draft, amount=fact.amount, day=fact.effective_date)
