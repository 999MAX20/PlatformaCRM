"""Preview and confirm a supplier for selected receipts in one branch."""

from django.core import signing
from django.db import transaction
from rest_framework.exceptions import NotFound

from apps.core.domain_errors import InvalidTransition
from apps.core.idempotency import CRMCommandResult, canonical_request_hash

from .stock_lots import branch_remaining_lots
from .stock_models import StockMaterial, StockMovement
from .stock_receipt_expiry import assert_receipt_supplier_access, set_receipt_supplier


MAX_RECEIPTS = 50
TOKEN_SALT = "stock-supplier-batch"


def _lots(business, branch, receipts):
    return list(branch_remaining_lots(business, branch)
                .filter(movement_id__in=receipts, movement__kind=StockMovement.Kinds.RECEIPT)
                .select_related("movement__material", "movement__receipt_supplier").order_by("movement_id"))


def _rows(lots):
    rows = []
    for lot in lots:
        material = lot.movement.material
        supplier = getattr(lot.movement, "receipt_supplier", None)
        rows.append({
            "receipt": lot.movement_id,
            "material": material.name,
            "sku": material.sku,
            "lot_code": lot.lot_code,
            "unit": material.unit,
            "remaining": str(lot.remaining),
            "supplier_name": supplier.name if supplier and supplier.name else None,
        })
    return rows


def _claim(actor, business, branch, rows, supplier_name, reason):
    return canonical_request_hash([actor.pk, business.pk, branch.pk, rows, supplier_name, reason])


def preview(actor, business, branch, *, receipts, supplier_name, reason):
    assert_receipt_supplier_access(actor, business, branch)
    rows = _rows(_lots(business, branch, receipts))
    if len(rows) != len(receipts):
        raise NotFound("A selected receipt is unavailable.")
    confirmation = None
    if all(row["supplier_name"] is None for row in rows):
        confirmation = signing.Signer(salt=TOKEN_SALT).sign(_claim(actor, business, branch, rows, supplier_name, reason))
    return {"items": rows, "supplier_name": supplier_name, "confirmation": confirmation}


@transaction.atomic
def confirm(actor, business, branch, *, receipts, supplier_name, reason, confirmation):
    assert_receipt_supplier_access(actor, business, branch)
    try:
        claim = signing.Signer(salt=TOKEN_SALT).unsign(confirmation)
    except signing.BadSignature:
        raise InvalidTransition("Refresh the supplier preview before saving.") from None
    initial = _lots(business, branch, receipts)
    if len(initial) != len(receipts):
        raise InvalidTransition("Refresh the supplier preview before saving.")
    material_ids = {lot.movement.material_id for lot in initial}
    list(StockMaterial.objects.select_for_update().filter(business=business, pk__in=material_ids).order_by("pk"))
    assert_receipt_supplier_access(actor, business, branch)
    lots = _lots(business, branch, receipts)
    rows = _rows(lots)
    if (len(rows) != len(receipts) or any(row["supplier_name"] is not None for row in rows)
            or claim != _claim(actor, business, branch, rows, supplier_name, reason)):
        raise InvalidTransition("Refresh the supplier preview before saving.")

    for lot in lots:
        set_receipt_supplier(actor, business, branch, lot.movement, supplier_name, reason)
    return CRMCommandResult(data={"receipts": [lot.movement_id for lot in lots], "supplier_name": supplier_name},
                            status_code=200, resource=lots[0].movement)
