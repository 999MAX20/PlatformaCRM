"""Prepare a points account for a company without activating a program."""
from django.db import transaction
from django.shortcuts import get_object_or_404
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.businesses.models import Business
from apps.core.audit import write_actor_audit_log
from apps.core.domain_errors import InvalidTransition
from apps.core.idempotency import CRMCommandResult
from apps.core.models import AuditLog

from .models import CompanyBonusAccount, LoyaltyProgram


def assert_company_issuer(actor, issuer):
    if issuer.owner_id != actor.pk:
        raise PermissionDenied("Direct ownership is required for preparing company accounts.")


def company_program(issuer, program_id, *, for_update=False):
    programs = LoyaltyProgram.objects.select_for_update() if for_update else LoyaltyProgram.objects
    return get_object_or_404(programs, issuer=issuer, audience=LoyaltyProgram.Audiences.B2B, pk=program_id)


def candidate_companies(actor, issuer):
    return Business.objects.filter(owner=actor, status__in=(Business.Statuses.ACTIVE, Business.Statuses.TRIAL)).exclude(pk=issuer.pk)


def available_company(actor, issuer, beneficiary_id):
    beneficiary = candidate_companies(actor, issuer).filter(pk=beneficiary_id).first()
    if beneficiary is None:
        raise ValidationError({"beneficiary_id": "Select another active company you own."})
    return beneficiary


def company_account_data(account):
    return {"id": account.pk, "beneficiary": account.beneficiary_id, "beneficiary_name": account.beneficiary.name,
            "unit": "points", "state": "prepared", "prepared_in_revision": account.prepared_in_revision,
            "created_at": account.created_at.isoformat()}


def company_account_selection(actor, program, *, beneficiary_id=None):
    issuer = program.issuer
    accounts = CompanyBonusAccount.objects.filter(
        program=program, program__issuer__owner=actor, beneficiary__in=candidate_companies(actor, issuer),
    ).select_related("beneficiary").order_by("-pk")
    if beneficiary_id is not None:
        available_company(actor, issuer, beneficiary_id)
        accounts = accounts.filter(beneficiary_id=beneficiary_id)
    return accounts


def lock_company_pair(actor, issuer, beneficiary_id):
    companies = {company.pk: company for company in Business.objects.select_for_update()
                 .filter(pk__in=(issuer.pk, beneficiary_id)).order_by("pk")}
    assert_company_issuer(actor, companies[issuer.pk])
    return available_company(actor, issuer, beneficiary_id)


@transaction.atomic
def prepare_company_account(actor, issuer, *, program_id, beneficiary_id, expected_revision):
    beneficiary = lock_company_pair(actor, issuer, beneficiary_id)
    program = company_program(issuer, program_id, for_update=True)
    revision = program.drafts.values_list("revision", flat=True).first()
    if revision != expected_revision:
        raise InvalidTransition("Review the latest program draft before preparing a company account.")
    account, created = CompanyBonusAccount.objects.get_or_create(
        program=program, beneficiary=beneficiary, defaults={"prepared_in_revision": revision, "created_by": actor},
    )
    if created:
        write_actor_audit_log(actor=actor, business=issuer, instance=account, action=AuditLog.Actions.CREATE,
                             metadata={"kind": "loyalty_company_account", "program": program.pk,
                                       "beneficiary": beneficiary.pk, "revision": revision})
    return CRMCommandResult(data=company_account_data(account), status_code=201 if created else 200, resource=account)
