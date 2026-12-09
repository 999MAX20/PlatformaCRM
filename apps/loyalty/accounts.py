"""Prepare a customer identity for an issuer's B2C program."""
from django.db import transaction
from django.shortcuts import get_object_or_404
from rest_framework.exceptions import ValidationError

from apps.clients.models import Client
from apps.core.audit import write_actor_audit_log
from apps.core.domain_errors import InvalidTransition
from apps.core.idempotency import CRMCommandResult
from apps.core.models import AuditLog

from .models import CustomerBonusAccount, LoyaltyProgram


def customer_program(business, program_id, *, for_update=False):
    programs = LoyaltyProgram.objects.select_for_update() if for_update else LoyaltyProgram.objects
    return get_object_or_404(programs, issuer=business, audience=LoyaltyProgram.Audiences.B2C, pk=program_id)


def account_data(account):
    return {"id": account.pk, "client": account.client_id, "client_name": account.client.full_name,
            "prepared_in_revision": account.prepared_in_revision, "created_at": account.created_at.isoformat(), "state": "prepared"}


def available_client(business, client_id, *, for_update=False):
    clients = Client.objects.select_for_update() if for_update else Client.objects
    client = clients.filter(business=business, pk=client_id, is_archived=False, archived_at__isnull=True).first()
    if client is None:
        raise ValidationError({"client_id": "Select an active client available to this business."})
    return client


def customer_account_selection(program, *, client_id=None):
    accounts = CustomerBonusAccount.objects.filter(
        program=program, client__business_id=program.issuer_id,
    ).select_related("client").order_by("-pk")
    if client_id is not None:
        if not Client.objects.filter(business_id=program.issuer_id, pk=client_id).exists():
            raise ValidationError({"client_id": "Select a client available to this business."})
        accounts = accounts.filter(client_id=client_id)
    return accounts


def account_page(program, rows):
    active_draft = program.drafts.first()
    return {"program": program.pk, "program_name": active_draft.name if active_draft else None,
            "current_revision": active_draft.revision if active_draft else None,
            "items": rows[:50], "next": rows[49]["id"] if len(rows) > 50 else None}


def customer_account_rows(selection, *, before=None):
    if before is not None:
        selection = selection.filter(pk__lt=before)
    return [account_data(account) for account in selection[:51]]


@transaction.atomic
def prepare_customer_account(actor, business, *, program_id, client_id, expected_revision):
    program = customer_program(business, program_id, for_update=True)
    current_revision = program.drafts.values_list("revision", flat=True).first()
    if current_revision != expected_revision:
        raise InvalidTransition("Review the latest program draft before preparing a customer account.")
    client = available_client(business, client_id, for_update=True)
    account, created = CustomerBonusAccount.objects.get_or_create(
        program=program, client=client, defaults={"prepared_in_revision": current_revision, "created_by": actor},
    )
    if created:
        write_actor_audit_log(actor=actor, business=business, instance=account, action=AuditLog.Actions.CREATE,
                              metadata={"kind": "loyalty_customer_account", "program": program.pk,
                                        "revision": current_revision})
    return CRMCommandResult(data=account_data(account), status_code=201 if created else 200, resource=account)
