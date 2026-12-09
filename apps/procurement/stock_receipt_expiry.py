"""Confirm missing details or opening conditions for an unused, tracked receipt."""
from zoneinfo import ZoneInfo

from django.db import transaction
from django.db.models import F, Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from apps.branches.access import assert_branch_access
from apps.businesses.access import Actions
from apps.core.audit import write_actor_audit_log
from apps.core.domain_errors import DomainAPIException
from apps.core.idempotency import CRMCommandResult
from apps.core.models import AuditLog

from . import stock
from .stock_models import StockLotAllocation, StockMaterial, StockMovement, StockReceiptDetails, StockReceiptSupplier


class ReceiptExpiryReviewRequired(DomainAPIException):
    status_code = 409
    default_detail = "Review linked stock movements or the confirmed expiry before changing this receipt."
    error_code = "stock_receipt_expiry_review"
    category = "conflict"


class ReceiptOpeningReviewRequired(DomainAPIException):
    status_code = 409
    default_detail = "Check the original lot expiry and linked movements before recording opening."
    error_code = "stock_receipt_opening_review"
    category = "conflict"


class ReceiptLotCodeReviewRequired(DomainAPIException):
    status_code = 409
    default_detail = "Review linked stock movements or the confirmed lot number before changing this receipt."
    error_code = "stock_receipt_lot_code_review"
    category = "conflict"


class ReceiptSupplierReviewRequired(DomainAPIException):
    status_code = 409
    default_detail = "A supplier has already been confirmed for this receipt."
    error_code = "stock_receipt_supplier_review"
    category = "conflict"


def assert_receipt_metadata_access(actor, business, branch, *, field="expires_on"):
    stock.assert_catalog(actor, business, Actions.UPDATE)
    assert_branch_access(actor, business, branch, active=True)
    stock.assert_internal_authority(business)
    if not stock.receipt_details_enabled(business):
        raise ValidationError({field: "stock_receipt_details_unavailable"})


def assert_receipt_supplier_access(actor, business, branch):
    assert_receipt_metadata_access(actor, business, branch, field="supplier_name")
    if not stock.receipt_suppliers_available():
        raise ValidationError({"supplier_name": "stock_receipt_details_unavailable"})


def _locked_receipt(business, branch, material_id, receipt_id):
    material = get_object_or_404(StockMaterial.objects.select_for_update(), business=business, pk=material_id)
    return get_object_or_404(StockMovement, material=material, branch=branch, pk=receipt_id,
                            kind=StockMovement.Kinds.RECEIPT, lot_tracking=True)


@transaction.atomic
def clarify_receipt_expiry(*, actor, business, branch, material_id, receipt_id, expires_on, reason):
    assert_receipt_metadata_access(actor, business, branch)
    receipt = _locked_receipt(business, branch, material_id, receipt_id)
    details = StockReceiptDetails.objects.filter(movement=receipt).first()
    if details is not None and details.expires_on is not None:
        raise ReceiptExpiryReviewRequired()
    if receipt_has_use(receipt, details):
        raise ReceiptExpiryReviewRequired()

    set_receipt_expiry(actor, business, branch, receipt, details, expires_on, reason)
    return CRMCommandResult(data={"receipt_id": receipt.pk, "expires_on": expires_on.isoformat()},
                            status_code=200, resource=receipt)


def set_receipt_expiry(actor, business, branch, receipt, details, expires_on, reason):
    """Store a checked, previously unknown expiry while the material is locked."""
    if details is None:
        StockReceiptDetails.objects.create(movement=receipt, expires_on=expires_on)
    else:
        details.expires_on = expires_on
        details.save(update_fields=["expires_on"])
    write_actor_audit_log(actor=actor, action=AuditLog.Actions.UPDATE, instance=receipt, business=business,
        metadata={"kind": stock.RECEIPT_EXPIRY_AUDIT_KIND, "branch_id": branch.pk, "previous_expires_on": None,
                  "expires_on": expires_on.isoformat(), "reason": reason})


@transaction.atomic
def clarify_receipt_lot_code(*, actor, business, branch, material_id, receipt_id, lot_code, reason):
    assert_receipt_metadata_access(actor, business, branch, field="lot_code")
    receipt = _locked_receipt(business, branch, material_id, receipt_id)
    details = StockReceiptDetails.objects.filter(movement=receipt).first()
    previous = details.lot_code if details is not None else None
    if previous or receipt_has_use(receipt, details):
        raise ReceiptLotCodeReviewRequired()

    set_receipt_lot_code(actor, business, branch, receipt, details, lot_code, reason)
    return CRMCommandResult(data={"receipt_id": receipt.pk, "lot_code": lot_code}, status_code=200, resource=receipt)


def set_receipt_lot_code(actor, business, branch, receipt, details, lot_code, reason):
    """Store a checked, previously unknown lot number while the material is locked."""
    previous = details.lot_code if details is not None else None
    if details is None:
        StockReceiptDetails.objects.create(movement=receipt, lot_code=lot_code)
    else:
        details.lot_code = lot_code
        details.save(update_fields=["lot_code"])
    write_actor_audit_log(actor=actor, action=AuditLog.Actions.UPDATE, instance=receipt, business=business,
        metadata={"kind": stock.RECEIPT_LOT_CODE_AUDIT_KIND, "branch_id": branch.pk, "previous_lot_code": previous,
                  "lot_code": lot_code, "reason": reason})


@transaction.atomic
def clarify_receipt_supplier(*, actor, business, branch, material_id, receipt_id, supplier_name, reason):
    assert_receipt_supplier_access(actor, business, branch)
    receipt = _locked_receipt(business, branch, material_id, receipt_id)
    set_receipt_supplier(actor, business, branch, receipt, supplier_name, reason)
    return CRMCommandResult(data={"receipt_id": receipt.pk, "supplier_name": supplier_name}, status_code=200, resource=receipt)


def set_receipt_supplier(actor, business, branch, receipt, supplier_name, reason):
    """Store supplier metadata while the receipt's material is locked."""
    supplier = StockReceiptSupplier.objects.filter(movement=receipt).first()
    previous = supplier.name if supplier is not None else None
    if previous:
        raise ReceiptSupplierReviewRequired()

    if supplier is None:
        StockReceiptSupplier.objects.create(movement=receipt, name=supplier_name)
    else:
        supplier.name = supplier_name
        supplier.save(update_fields=["name"])
    write_actor_audit_log(actor=actor, action=AuditLog.Actions.UPDATE, instance=receipt, business=business,
        metadata={"kind": stock.RECEIPT_SUPPLIER_AUDIT_KIND, "branch_id": branch.pk, "previous_supplier_name": previous,
                  "supplier_name": supplier_name, "reason": reason})


def receipt_has_use(receipt, details):
    if details is not None and StockLotAllocation.objects.filter(receipt=details).exists():
        return True
    return unattributed_receipt_decreases(receipt.material_id, receipt.branch_id, receipt.pk).exists()


def unattributed_receipt_decreases(material_id, branch_id, receipt_id):
    # A decrease with no lot reference could have used part of this receipt.
    return StockMovement.objects.filter(
        material_id=material_id, branch_id=branch_id, pk__gt=receipt_id, quantity__lt=F("previous"),
    ).filter(Q(lot_tracking=False) | Q(lot_allocations__receipt__isnull=True))


@transaction.atomic
def record_receipt_opening(*, actor, business, branch, material_id, receipt_id, opened_on, usable_through, source,
                           whole_receipt_confirmed):
    assert_receipt_metadata_access(actor, business, branch)
    if not whole_receipt_confirmed:
        raise ValidationError({"whole_receipt_confirmed": "stock_receipt_opening_confirmation"})
    receipt = _locked_receipt(business, branch, material_id, receipt_id)
    details = StockReceiptDetails.objects.filter(movement=receipt).first()
    if details is None or not details.lot_code or details.expires_on is None or receipt_has_use(receipt, details):
        raise ReceiptOpeningReviewRequired()
    if AuditLog.objects.filter(business=business, entity_type="StockMovement", entity_id=str(receipt.pk),
                              metadata__kind=stock.RECEIPT_OPENING_AUDIT_KIND).exists():
        raise ReceiptOpeningReviewRequired()

    zone = ZoneInfo(business.timezone)
    if not (timezone.localdate(receipt.created_at, zone) <= opened_on <= timezone.localdate(timezone=zone)):
        raise ValidationError({"opened_on": "stock_receipt_opening_date"})
    if usable_through < opened_on or details.expires_on < opened_on:
        raise ValidationError({"usable_through": "stock_receipt_opening_limit"})
    expiry = min(details.expires_on, usable_through)
    facts = {"opened_on": opened_on.isoformat(), "original_expires_on": details.expires_on.isoformat(),
             "usable_through": usable_through.isoformat(), "source": source}
    details.expires_on = expiry
    details.save(update_fields=["expires_on"])
    write_actor_audit_log(actor=actor, action=AuditLog.Actions.UPDATE, instance=receipt, business=business,
        metadata={"kind": stock.RECEIPT_OPENING_AUDIT_KIND, "branch_id": branch.pk, "opening": facts,
                  "expires_on": expiry.isoformat()})
    return CRMCommandResult(data={"receipt_id": receipt.pk, "receipt_opening": facts, "expires_on": expiry.isoformat()},
                            status_code=200, resource=receipt)
