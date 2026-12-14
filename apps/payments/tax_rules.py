"""Store auditable proposals while tax postings use confirmed sources."""
from decimal import Decimal

from django.db import connection, transaction
from django.db.models import OuterRef, Subquery
from django.shortcuts import get_object_or_404
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.analytics.tax_preview import tax_example
from apps.businesses.access import get_membership, user_is_business_owner
from apps.businesses.dental_access import position_for
from apps.businesses.models import Business, BusinessMember, StaffPosition
from apps.core.audit import write_actor_audit_log
from apps.core.domain_errors import InvalidTransition
from apps.core.idempotency import CRMCommandResult
from apps.core.models import AuditLog

from .tax_rule_models import TaxRule, TaxRuleDraft


def _is_accountant(member, business):
    if member is None:
        return False
    if business.business_type == Business.BusinessTypes.DENTISTRY:
        return position_for(member) == StaffPosition.ACCOUNTANT
    return member.role == BusinessMember.Roles.ACCOUNTANT


def has_tax_rules_role(actor, business):
    if user_is_business_owner(actor, business):
        return True
    member = get_membership(actor, business)
    return _is_accountant(member, business)


def tax_rules_available():
    required = {TaxRule._meta.db_table, TaxRuleDraft._meta.db_table}
    return required <= set(connection.introspection.table_names())


def draft_data(draft):
    return {
        "rule": draft.rule_id, "name": draft.rule.name, "tax_kind": draft.rule.kind,
        "revision": draft.revision, "state": "draft", "applicability": draft.applicability,
        "basis": draft.basis, "rate": None if draft.rate is None else format(draft.rate, ".4f"),
        "fixed_amount": None if draft.fixed_amount is None else format(draft.fixed_amount, ".2f"),
        "vat_price": draft.vat_price, "starts_on": draft.starts_on.isoformat(),
        "ends_on": draft.ends_on.isoformat() if draft.ends_on is not None else None,
        "evidence": draft.evidence, "author": draft.created_by_id, "created_at": draft.created_at.isoformat(),
    }


def rule_drafts(business, *, tax_kind=None, before=None):
    latest = TaxRuleDraft.objects.filter(rule_id=OuterRef("rule_id")).values("pk")[:1]
    rows = TaxRuleDraft.objects.select_related("rule").filter(rule__business=business, pk=Subquery(latest))
    if tax_kind is not None:
        rows = rows.filter(rule__kind=tax_kind)
    if before is not None:
        rows = rows.filter(rule_id__lt=before)
    rows = list(rows.order_by("-rule_id")[:51])
    return {"items": [draft_data(draft) for draft in rows[:50]], "next": rows[49].rule_id if len(rows) > 50 else None}


def rule_history(business, rule_id, *, before=None):
    rule = get_object_or_404(TaxRule, business=business, pk=rule_id)
    history = rule.drafts.select_related("rule")
    if before is not None:
        history = history.filter(revision__lt=before)
    rows = list(history[:51])
    return {"items": [draft_data(draft) for draft in rows[:50]], "next": rows[49].revision if len(rows) > 50 else None}


def vat_draft_example(business, rule_id, *, revision, price):
    draft = get_object_or_404(TaxRuleDraft.objects.select_related("rule"),
        rule__business=business, rule_id=rule_id, rule__kind=TaxRule.Kinds.VAT, revision=revision)
    applicability = draft.applicability
    states = TaxRuleDraft.Applicability
    if applicability in (states.EXEMPT, states.NOT_APPLICABLE):
        mode, rate = "not_applicable", None
    elif applicability == states.ZERO_RATE:
        mode, rate = draft.vat_price or TaxRuleDraft.VATPrice.EXCLUDED, Decimal(0)
    else:
        mode, rate = draft.vat_price, draft.rate
    ready = applicability != states.UNKNOWN and (mode == "not_applicable" or bool(mode and rate is not None))
    values = tax_example(price=price, price_mode=mode, vat_rate=rate) if ready else {}
    return {
        "state": "example" if ready else "insufficient_rule", "currency": business.currency,
        "draft": draft_data(draft), "price": format(price, ".2f"),
        **{key: format(value, ".2f") if (value := values.get(key)) is not None else None
           for key in ("revenue_without_vat", "output_vat", "price_with_vat")},
    }


def _lock_editor(actor, business):
    locked = Business.objects.select_for_update().get(pk=business.pk)
    if user_is_business_owner(actor, locked):
        return locked
    allowed = BusinessMember.objects.select_for_update().filter(
        business=locked, user=actor, is_active=True,
    ).first()
    if not _is_accountant(allowed, locked):
        raise PermissionDenied("Tax draft access is required.")
    return locked


def _append(actor, rule, revision, terms):
    if terms.get("vat_price") and (rule.kind != TaxRule.Kinds.VAT or terms["applicability"] not in
                                   (TaxRuleDraft.Applicability.TAXABLE, TaxRuleDraft.Applicability.ZERO_RATE)):
        raise ValidationError({"vat_price": "VAT price treatment requires an applicable VAT rule."})
    draft = TaxRuleDraft.objects.create(rule=rule, revision=revision, created_by=actor, **terms)
    write_actor_audit_log(actor=actor, business=rule.business, instance=draft, action=AuditLog.Actions.CREATE,
                         metadata={"kind": "tax_rule_draft", "rule": rule.pk, "revision": revision})
    return CRMCommandResult(data=draft_data(draft), status_code=201, resource=draft)


@transaction.atomic
def create_rule(actor, business, *, name, tax_kind, terms):
    business = _lock_editor(actor, business)
    rule = TaxRule.objects.create(business=business, name=name, kind=tax_kind)
    return _append(actor, rule, 1, terms)


@transaction.atomic
def revise_rule(actor, business, *, rule_id, expected_revision, terms):
    business = _lock_editor(actor, business)
    rule = get_object_or_404(TaxRule.objects.select_for_update(), business=business, pk=rule_id)
    latest = rule.drafts.values_list("revision", flat=True).first()
    if latest != expected_revision:
        raise InvalidTransition("Review the latest tax rule draft before saving a new version.")
    return _append(actor, rule, latest + 1, terms)
