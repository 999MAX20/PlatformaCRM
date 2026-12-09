"""Preview and confirm missing metadata for selected receipts in one branch."""

from django.core import signing
from django.db import transaction
from django.db.models import Exists, OuterRef
from rest_framework.exceptions import NotFound

from apps.core.domain_errors import InvalidTransition
from apps.core.idempotency import CRMCommandResult, canonical_request_hash

from .stock_lots import branch_remaining_lots
from .stock_models import StockLotAllocation, StockMaterial, StockMovement
from .stock_receipt_expiry import (
    assert_receipt_metadata_access, assert_receipt_supplier_access, set_receipt_expiry, set_receipt_supplier,
    unattributed_receipt_decreases,
)


MAX_RECEIPTS = 50
SUPPLIER = "supplier_name"
EXPIRY = "expires_on"
TOKEN_SALTS = {SUPPLIER: "stock-supplier-batch", EXPIRY: "stock-expiry-batch"}


def assert_update_access(actor, business, branch, field):
    if field == SUPPLIER:
        assert_receipt_supplier_access(actor, business, branch)
    else:
        assert_receipt_metadata_access(actor, business, branch)


def _lots(business, branch, receipts, field):
    lots = (branch_remaining_lots(business, branch)
            .filter(movement_id__in=receipts, movement__kind=StockMovement.Kinds.RECEIPT)
            .select_related("movement__material").order_by("movement_id"))
    if field == SUPPLIER:
        return list(lots.select_related("movement__receipt_supplier"))
    return list(lots.annotate(
        batch_used=Exists(StockLotAllocation.objects.filter(receipt_id=OuterRef("pk"))) |
        Exists(unattributed_receipt_decreases(OuterRef("movement__material_id"), branch.pk, OuterRef("movement_id"))),
    ))


def _rows(lots, field):
    rows = []
    for lot in lots:
        material = lot.movement.material
        row = {
            "receipt": lot.movement_id,
            "material": material.name,
            "sku": material.sku,
            "lot_code": lot.lot_code,
            "unit": material.unit,
            "remaining": str(lot.remaining),
        }
        if field == SUPPLIER:
            supplier = getattr(lot.movement, "receipt_supplier", None)
            row[SUPPLIER] = supplier.name if supplier and supplier.name else None
        else:
            row[EXPIRY] = lot.expires_on.isoformat() if lot.expires_on else None
            row["used"] = lot.batch_used
        rows.append(row)
    return rows


def _claim(actor, business, branch, rows, value, reason):
    return canonical_request_hash([actor.pk, business.pk, branch.pk, rows, value, reason])


def _eligible(rows, field):
    return all(row[field] is None and not row.get("used", False) for row in rows)


def preview(actor, business, branch, *, receipts, field, value, reason):
    assert_update_access(actor, business, branch, field)
    rows = _rows(_lots(business, branch, receipts, field), field)
    if len(rows) != len(receipts):
        raise NotFound("A selected receipt is unavailable.")
    confirmation = None
    if _eligible(rows, field):
        confirmation = signing.Signer(salt=TOKEN_SALTS[field]).sign(_claim(actor, business, branch, rows, value, reason))
    return {"items": rows, field: value, "confirmation": confirmation}


@transaction.atomic
def confirm(actor, business, branch, *, receipts, field, value, reason, confirmation):
    assert_update_access(actor, business, branch, field)
    try:
        claim = signing.Signer(salt=TOKEN_SALTS[field]).unsign(confirmation)
    except signing.BadSignature:
        raise InvalidTransition("Refresh the receipt preview before saving.") from None
    initial = _lots(business, branch, receipts, field)
    if len(initial) != len(receipts):
        raise InvalidTransition("Refresh the receipt preview before saving.")
    material_ids = {lot.movement.material_id for lot in initial}
    list(StockMaterial.objects.select_for_update().filter(business=business, pk__in=material_ids).order_by("pk"))
    assert_update_access(actor, business, branch, field)
    lots = _lots(business, branch, receipts, field)
    rows = _rows(lots, field)
    if len(rows) != len(receipts) or not _eligible(rows, field) or claim != _claim(actor, business, branch, rows, value, reason):
        raise InvalidTransition("Refresh the receipt preview before saving.")

    for lot in lots:
        if field == SUPPLIER:
            set_receipt_supplier(actor, business, branch, lot.movement, value, reason)
        else:
            set_receipt_expiry(actor, business, branch, lot.movement, lot, value, reason)
    confirmed_value = value.isoformat() if field == EXPIRY else value
    return CRMCommandResult(data={"receipts": [lot.movement_id for lot in lots], field: confirmed_value},
                            status_code=200, resource=lots[0].movement)
