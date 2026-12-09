from django.db.models import CharField
from django.db.models.functions import Cast
from django.shortcuts import get_object_or_404
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.branches.access import accessible_branches
from apps.businesses.access import Actions

from . import stock
from .stock_models import StockMaterial, StockMovement


ENTITY_TYPE = "stock_receipt"


def can_view_receipt_files(actor, business):
    return stock.catalog_allowed(actor, business, Actions.VIEW) and stock.receipt_cost_visible(actor, business)


def visible_receipts(actor, business):
    receipts = StockMovement.objects.annotate(file_entity_id=Cast("pk", output_field=CharField(max_length=64)))
    if not can_view_receipt_files(actor, business):
        return receipts.none()
    return receipts.filter(
        material__business=business, branch__in=accessible_branches(actor, business, active_only=True),
        kind=StockMovement.Kinds.RECEIPT,
    )


def visible_material_receipts(actor, business, branch_id, material_id):
    if not can_view_receipt_files(actor, business):
        raise PermissionDenied()
    branch = stock.branch_for(actor, business, branch_id)
    material = get_object_or_404(StockMaterial, business=business, pk=material_id)
    return visible_receipts(actor, business).filter(branch=branch, material=material)


def assert_receipt_file_access(actor, business, entity_id, *, writing=False):
    if not can_view_receipt_files(actor, business):
        raise PermissionDenied()
    if writing:
        stock.assert_catalog(actor, business, Actions.UPDATE)
    if not entity_id.isascii() or not entity_id.isdecimal() or entity_id.startswith("0") or len(entity_id) > 19:
        raise ValidationError({"entity_id": "Invalid stock receipt identifier."})
    get_object_or_404(visible_receipts(actor, business), file_entity_id=entity_id)


def receipt_file_business(actor, business_id):
    if not business_id.isascii() or not business_id.isdecimal() or len(business_id) > 19:
        raise ValidationError({"business": "Invalid business identifier."})
    if not 0 < int(business_id) <= 9223372036854775807:
        raise ValidationError({"business": "Invalid business identifier."})
    return stock.stock_business(actor, business_id)
