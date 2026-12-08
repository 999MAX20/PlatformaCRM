"""Prepare an internal transfer using two accounts without submitting a posting."""
from django.db import connection, transaction
from django.db.models import Q
from rest_framework.exceptions import ValidationError

from apps.core.audit import write_actor_audit_log
from apps.core.idempotency import CRMCommandResult
from apps.core.models import AuditLog

from .finance_accounts import account_business, account_item, active_account_sources, visible_branches
from .finance_transfer_models import FinanceTransferDraft


def available():
    return FinanceTransferDraft._meta.db_table in connection.introspection.table_names()


def _item(draft):
    source = draft.source_register or draft.source_account
    destination = draft.destination_register or draft.destination_account
    return {
        "id": draft.pk, "state": "draft", "currency": draft.currency, "amount": format(draft.amount, ".2f"),
        "transfer_date": draft.transfer_date.isoformat(), "reason": draft.reason,
        "source": account_item(source, "cash" if draft.source_register_id else source.kind),
        "destination": account_item(destination, "cash" if draft.destination_register_id else destination.kind),
    }


def drafts(actor, business, before):
    registers, accounts = active_account_sources(business, visible_branches(actor, business))
    records = FinanceTransferDraft.objects.filter(business=business).filter(
        Q(source_register__in=registers) | Q(source_account__in=accounts),
        Q(destination_register__in=registers) | Q(destination_account__in=accounts),
    ).select_related("source_register__branch", "source_account__branch",
                     "destination_register__branch", "destination_account__branch")
    if before is not None:
        records = records.filter(pk__lt=before)
    page = list(records.order_by("-pk")[:51])
    return {"items": [_item(row) for row in page[:50]], "next": page[49].pk if len(page) > 50 else None}


def transfer_accounts(actor, business, source, destination):
    if source == destination:
        raise ValidationError({"destination": "Choose a different destination account."})
    registers, accounts = active_account_sources(business, visible_branches(actor, business))
    result = {}
    for side, reference in (("source", source), ("destination", destination)):
        cash = reference["type"] == "cash"
        account = (registers if cash else accounts).select_related("branch").filter(pk=reference["id"]).first()
        if account is None:
            raise ValidationError({side: "Select an available account."})
        result[f"{side}_{'register' if cash else 'account'}"] = account
    return result


@transaction.atomic
def create_draft(actor, business, *, source, destination, amount, transfer_date, reason):
    business = account_business(actor, business.pk, write=True)
    endpoints = transfer_accounts(actor, business, source, destination)
    draft = FinanceTransferDraft.objects.create(business=business, currency=business.currency,
        amount=amount, transfer_date=transfer_date, reason=reason, created_by=actor, **endpoints)
    write_actor_audit_log(actor=actor, business=business, instance=draft, action=AuditLog.Actions.CREATE,
        metadata={"kind": "finance_transfer_draft", "source": dict(source), "destination": dict(destination)})
    return CRMCommandResult(data=_item(draft), status_code=201, resource=draft)
