"""Internal inventory. All quantity changes append to a branch-scoped ledger."""
from datetime import datetime, time, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

from django.conf import settings
from django.db import IntegrityError, connection, transaction
from django.db.models import Case, CharField, Exists, F, OuterRef, Prefetch, Q, Subquery, Sum, Value, When
from django.db.models.functions import Cast, Coalesce, Greatest, Least
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.branches.access import accessible_branches, assert_all_branch_access, assert_branch_access, has_all_branch_access
from apps.businesses.access import Actions, Resources, assert_can, can, can_view_sensitive_field
from apps.businesses.capabilities import resource_is_enabled
from apps.businesses.models import Business, RolePermission
from apps.core.audit import write_actor_audit_log
from apps.core.idempotency import CRMCommandResult, run_idempotent_crm_command
from apps.core.domain_errors import DomainAPIException, InvalidTransition
from apps.core.models import AuditLog
from apps.core.permissions import accessible_businesses
from apps.scheduling.models import Appointment

from .stock_consumption_outbox import record_consumption_delivery
from .stock_models import (
    LOT_STOCK_IN, StockExternalAuthority, StockLotAllocation, StockMaterial, StockMaterialBranchLimits, StockMaterialGTIN,
    StockMaterialLabel,
    StockMaterialLotRequirement, StockMaterialManufacturer, StockMaterialPurchasePackaging,
    StockMaterialStorageInstruction, StockMovement,
    StockReceiptDetails, StockReceiptSupplier,
)
from .stock_lots import (
    FEFO_ORDER, branch_lots, net_allocated_quantity, numbered_usable_lot, plan_lot_allocations, remaining_lots,
    return_origins,
)


ZERO = Decimal("0.000")
MAX_QUANTITY = Decimal("999999999.999")
GTIN_LENGTHS = (8, 12, 13, 14)
RECEIPT_PACKAGING_AUDIT_KIND = "stock_receipt_packaging"
WHOLE_UNITS = {StockMaterial.Units.PIECE, StockMaterial.Units.PAIR, StockMaterial.Units.PACK}
RECEIPT_EXPIRY_AUDIT_KIND = "stock_receipt_expiry_clarified"
RECEIPT_LOT_CODE_AUDIT_KIND = "stock_receipt_lot_code_clarified"
RECEIPT_SUPPLIER_AUDIT_KIND = "stock_receipt_supplier_clarified"
RECEIPT_OPENING_AUDIT_KIND = "stock_receipt_opening_recorded"


class StaleStock(DomainAPIException):
    status_code = 409
    default_detail = "stock_changed"
    error_code = "stock_changed"
    category = "conflict"


class StaleStockLimits(StaleStock):
    default_detail = "stock_limits_changed"
    error_code = "stock_limits_changed"


class ExternalStockReadOnly(DomainAPIException):
    status_code = 409
    default_detail = "ERP manages stock quantities. Save and export a draft."
    error_code = "stock_erp_read_only"
    category = "conflict"


def external_authority_enabled(business):
    return (StockExternalAuthority._meta.db_table in connection.introspection.table_names()
            and StockExternalAuthority.objects.filter(business=business).exists())


def assert_internal_authority(business):
    if external_authority_enabled(business):
        raise ExternalStockReadOnly()


def stock_business(actor, business_id):
    return get_object_or_404(accessible_businesses(actor), pk=business_id)


def catalog_allowed(actor, business, action):
    permission = can(actor, business, Resources.CLINIC_SERVICES, action)
    return permission.allowed and permission.scope == RolePermission.Scopes.BUSINESS


def assert_catalog(actor, business, action):
    if not catalog_allowed(actor, business, action):
        raise PermissionDenied()


def branch_for(actor, business, branch_id):
    return get_object_or_404(accessible_branches(actor, business, active_only=True), pk=branch_id)


def receipt_details_enabled(business):
    return (settings.DENTAL_FINANCIAL_EVENTS_ENABLED
            and business.business_type == Business.BusinessTypes.DENTISTRY and business.currency == "KZT")


def receipt_suppliers_available():
    return StockReceiptSupplier._meta.db_table in connection.introspection.table_names()


def lot_requirements_available():
    return StockMaterialLotRequirement._meta.db_table in connection.introspection.table_names()


def purchase_packaging_available():
    return StockMaterialPurchasePackaging._meta.db_table in connection.introspection.table_names()


def manufacturer_details_available():
    return StockMaterialManufacturer._meta.db_table in connection.introspection.table_names()


def gtin_details_available():
    return StockMaterialGTIN._meta.db_table in connection.introspection.table_names()


def storage_instruction_available():
    return StockMaterialStorageInstruction._meta.db_table in connection.introspection.table_names()


def material_labels_available():
    return StockMaterialLabel._meta.db_table in connection.introspection.table_names()


def branch_limits_available():
    return StockMaterialBranchLimits._meta.db_table in connection.introspection.table_names()


def assert_material_labels_available():
    if not material_labels_available():
        raise InvalidTransition("Stock labels are unavailable until their migration is applied.")


def lot_tracking_enabled(business):
    if settings.DENTAL_FINANCIAL_EVENTS_ENABLED and business.business_type == Business.BusinessTypes.DENTISTRY:
        return True
    # A reporting/currency switch must not make already tracked expired stock available.
    return StockReceiptDetails.objects.filter(movement__material__business=business, movement__lot_tracking=True).exists()


def _receipt_cost_access(actor, business, action):
    permission = can(actor, business, Resources.PAYMENTS, action)
    return (resource_is_enabled(business, Resources.PAYMENTS) and permission.allowed
            and permission.scope == RolePermission.Scopes.BUSINESS
            and can_view_sensitive_field(actor, business, Resources.PAYMENTS, "amount"))


def receipt_cost_visible(actor, business):
    return _receipt_cost_access(actor, business, Actions.VIEW)


def receipt_cost_manageable(actor, business):
    return _receipt_cost_access(actor, business, Actions.MANAGE)


def assert_receipt_details(actor, business, kind, lines):
    details = [line["receipt_details"] for line in lines if line.get("receipt_details")]
    if not details:
        return
    if kind != StockMovement.Kinds.RECEIPT or not receipt_details_enabled(business):
        raise ValidationError({"lines": "stock_receipt_details_unavailable"})
    if (any(row.get("unit_cost") is not None for row in details)
            and not receipt_cost_manageable(actor, business)):
        raise PermissionDenied("Financial management access is required for prices.")


def prepared_demand_allowed(actor, business):
    if business.business_type != Business.BusinessTypes.DENTISTRY or not resource_is_enabled(business, Resources.APPOINTMENTS):
        return False
    permission = can(actor, business, Resources.APPOINTMENTS, Actions.VIEW)
    return permission.allowed and permission.scope == RolePermission.Scopes.BUSINESS


def inventory_context(actor, business):
    assert_catalog(actor, business, Actions.VIEW)
    can_prepare = catalog_allowed(actor, business, Actions.UPDATE)
    external_authority = external_authority_enabled(business)
    can_manage = can_prepare and not external_authority
    can_add_details = can_manage and receipt_details_enabled(business)
    can_view_receipt_cost = receipt_cost_visible(actor, business)
    can_manage_shared_catalog = can_manage and has_all_branch_access(actor, business)
    return {"branches": list(accessible_branches(actor, business, active_only=True).order_by("name", "id").values("id", "name")),
            "can_manage": can_manage, "can_add_receipt_details": can_add_details,
            "external_authority": external_authority, "can_prepare_receipt": can_prepare,
            "can_require_receipt_lot": can_add_details and lot_requirements_available(),
            "can_manage_purchase_packaging": can_manage_shared_catalog and purchase_packaging_available(),
            "can_manage_manufacturer_details": can_manage_shared_catalog and manufacturer_details_available(),
            "can_manage_gtin": can_manage_shared_catalog and gtin_details_available(),
            "can_manage_storage_instruction": can_manage_shared_catalog and storage_instruction_available(),
            "can_use_material_labels": not external_authority and material_labels_available(),
            "can_view_prepared_demand": not external_authority and prepared_demand_allowed(actor, business),
            "can_manage_branch_limits": can_manage and branch_limits_available(),
            "can_add_receipt_supplier": can_add_details and receipt_suppliers_available(),
            "can_view_receipt_files": can_view_receipt_cost, "can_view_receipt_cost": can_view_receipt_cost,
            "can_count_lots": can_manage and lot_tracking_enabled(business),
            "can_add_receipt_cost": can_add_details and receipt_cost_manageable(actor, business),
            "categories": list(StockMaterial.objects.filter(business=business).exclude(category="")
                               .order_by("category").values_list("category", flat=True).distinct())}


def valid_gtin(number):
    if len(number) not in GTIN_LENGTHS or not number.isascii() or not number.isdecimal():
        return False
    if not number.strip("0"):
        return False
    weighted = sum(int(digit) * (3 if position % 2 else 1)
                   for position, digit in enumerate(reversed(number)))
    return weighted % 10 == 0


def material_rows(business, branch, *, search="", category="", after=0, label=None, barcode=None,
                  include_manufacturer=False, include_gtin=False):
    latest = StockMovement.objects.filter(branch=branch, material_id=OuterRef("pk")).order_by("-pk")
    materials = StockMaterial.objects.filter(business=business, pk__gt=after).annotate(
        balance=Subquery(latest.values("quantity")[:1]), revision=Subquery(latest.values("pk")[:1]))
    requirement = (Exists(StockMaterialLotRequirement.objects.filter(material_id=OuterRef("pk")))
                   if lot_requirements_available() else Value(False))
    materials = materials.annotate(requires_receipt_lot=requirement)
    if label is not None:
        assert_material_labels_available()
        materials = materials.filter(internal_label__code=label)
    if barcode is not None:
        materials = materials.filter(barcode=barcode)
    if search:
        matches = Q(name__icontains=search) | Q(sku_key__contains=search.casefold()) | Q(barcode__icontains=search)
        if include_manufacturer:
            matches |= Q(manufacturer_details__name__icontains=search) | Q(manufacturer_details__article__icontains=search)
        if include_gtin and valid_gtin(search):
            significant = search.lstrip("0")
            matches |= Q(gtin_details__number__in=[significant.zfill(length) for length in GTIN_LENGTHS
                                                  if len(significant) <= length])
        materials = materials.filter(matches)
    if category:
        materials = materials.filter(category=category)
    return materials.order_by("pk")


def material_identity(material):
    return {"id": material.pk, "name": material.name, "category": material.category, "sku": material.sku,
            "barcode": material.barcode, "unit": material.unit}


def material_label(business, material_id):
    assert_internal_authority(business)
    assert_material_labels_available()
    material = get_object_or_404(StockMaterial, business=business, pk=material_id)
    code = StockMaterialLabel.objects.filter(material=material).values_list("code", flat=True).first()
    return {"code": str(code) if code is not None else None}


@transaction.atomic
def issue_material_label(*, actor, business, branch, material_id):
    assert_catalog(actor, business, Actions.UPDATE)
    assert_branch_access(actor, business, branch, active=True)
    assert_internal_authority(business)
    assert_material_labels_available()
    material = get_object_or_404(StockMaterial.objects.select_for_update(), business=business, pk=material_id)
    label, created = StockMaterialLabel.objects.get_or_create(material=material)
    if created:
        write_actor_audit_log(actor=actor, action=AuditLog.Actions.CREATE, instance=material, business=business,
            metadata={"kind": "stock_material_label_issued", "branch_id": branch.pk})
    return {"code": str(label.code)}


def material_item(material):
    item = material_identity(material) | {"quantity": str(getattr(material, "usable", material.balance) or ZERO),
                                         "revision": material.revision or 0}
    if getattr(material, "requires_receipt_lot", False):
        item["requires_receipt_lot"] = True
    return item


def purchase_packaging_data(packaging):
    factor = packaging.units_per_package if packaging else None
    return {"units_per_package": str(factor) if factor is not None else None, "revision": packaging.revision if packaging else 0}


def branch_limits_data(limits):
    if limits is None:
        return {"minimum": None, "maximum": None, "revision": 0}
    return {"minimum": str(limits.minimum) if limits.minimum is not None else None,
            "maximum": str(limits.maximum) if limits.maximum is not None else None,
            "revision": limits.revision}


def with_branch_limits(materials, branch):
    if not branch_limits_available():
        return materials
    return materials.prefetch_related(Prefetch("branch_limits", to_attr="selected_branch_limits",
        queryset=StockMaterialBranchLimits.objects.filter(branch=branch)))


def manufacturer_data(details):
    return {"name": details.name, "article": details.article, "revision": details.revision} if details else {
        "name": "", "article": "", "revision": 0,
    }


def gtin_data(details):
    return {"number": details.number, "revision": details.revision} if details else {"number": "", "revision": 0}


def storage_instruction_data(instruction):
    return {"instructions": instruction.instructions, "source": instruction.source, "revision": instruction.revision} if instruction else {
        "instructions": "", "source": "", "revision": 0,
    }


def catalog_material_item(material, *, include_purchase_packaging=False, include_manufacturer=False, include_gtin=False,
                          include_storage_instruction=False):
    item = material_item(material)
    if hasattr(material, "usable"):
        item["quantity_without_expired_lots"] = str(max(material.usable or ZERO, ZERO))
        item["quantity"] = str(material.balance or ZERO)
    if item.get("requires_receipt_lot"):
        item["numbered_quantity"] = str(material.numbered_quantity or ZERO)
    if include_purchase_packaging:
        item["purchase_packaging"] = purchase_packaging_data(getattr(material, "purchase_packaging", None))
    if include_manufacturer:
        item["manufacturer_details"] = manufacturer_data(getattr(material, "manufacturer_details", None))
    if include_gtin:
        item["gtin_details"] = gtin_data(getattr(material, "gtin_details", None))
    if include_storage_instruction:
        item["storage_instruction"] = storage_instruction_data(getattr(material, "storage_instruction", None))
    selected_limits = getattr(material, "selected_branch_limits", ())
    if selected_limits:
        item["branch_limits"] = branch_limits_data(selected_limits[0])
    return item


def visit_material_item(material):
    item = material_item(material)
    if item.get("requires_receipt_lot"):
        item["quantity"] = str(material.numbered_quantity or ZERO)
    return item


def available_material_rows(business, branch, *, search="", after=0):
    materials = material_rows(business, branch, search=search, after=after)
    if external_authority_enabled(business):
        return materials.none()
    tracked = lot_tracking_enabled(business)
    if tracked:
        materials = with_usable_quantity(materials, business, branch)
    usable_lookup = "usable__gt" if tracked else "balance__gt"
    return with_numbered_quantity(materials, business, branch).filter(
        Q(requires_receipt_lot=True, numbered_quantity__gt=0)
        | Q(requires_receipt_lot=False, **{usable_lookup: 0})
    )


def _lot_quantity(branch, receipt_filter, allocation_filter):
    received = StockMovement.objects.filter(
        material_id=OuterRef("pk"), branch=branch, lot_tracking=True, kind__in=LOT_STOCK_IN,
    ).filter(receipt_filter).order_by().values("material_id").annotate(
        total=Sum(F("quantity") - F("previous"))
    ).values("total")
    allocated = StockLotAllocation.objects.filter(
        receipt__movement__material_id=OuterRef("pk"), receipt__movement__branch=branch,
        receipt__movement__lot_tracking=True,
    ).filter(allocation_filter).order_by().values("receipt__movement__material_id").annotate(
        total=net_allocated_quantity()
    ).values("total")
    return Coalesce(Subquery(received), Value(ZERO)) - Coalesce(Subquery(allocated), Value(ZERO))


def with_numbered_quantity(materials, business, branch, *, day=None):
    day = day if day is not None else timezone.localdate(timezone=ZoneInfo(business.timezone))
    quantity = _lot_quantity(branch, numbered_usable_lot(day, "receipt_details__"), numbered_usable_lot(day, "receipt__"))
    return materials.annotate(numbered_quantity=Case(
        When(requires_receipt_lot=True, then=Greatest(Value(ZERO), Least(F("balance"), quantity))),
        default=Value(ZERO),
    ))


def with_usable_quantity(materials, business, branch, *, day=None):
    day = day if day is not None else timezone.localdate(timezone=ZoneInfo(business.timezone))
    expired = _lot_quantity(branch, Q(receipt_details__expires_on__lt=day), Q(receipt__expires_on__lt=day))
    return materials.annotate(usable=F("balance") - expired)


def with_expiring_quantity(materials, branch, start, through):
    received = Q(receipt_details__expires_on__range=(start, through))
    allocated = Q(receipt__expires_on__range=(start, through))
    numbered = _lot_quantity(branch, received & numbered_usable_lot(start, "receipt_details__"),
                              allocated & numbered_usable_lot(start, "receipt__"))
    return materials.annotate(expiring_quantity=Case(
        When(requires_receipt_lot=True, then=numbered), default=_lot_quantity(branch, received, allocated),
    ))


def page(rows, render, *, with_return_origins=False):
    items = list(rows[:51])
    shown = items[:50]
    rendered = [render(item) for item in shown]
    if with_return_origins:
        origins = return_origins(shown)
        for row in rendered:
            if row["id"] in origins:
                row["source_movement"] = origins[row["id"]]
    return {"items": rendered, "next": items[49].pk if len(items) > 50 else None}


def movement_item(item):
    actor_name = ""
    if item.actor:
        actor_name = item.actor.full_name or item.actor.get_full_name() or item.actor.username
    result = {"id": item.pk, "name": item.material.name, "unit": item.material.unit, "kind": item.kind,
            "quantity": str(item.quantity), "delta": str(item.quantity - item.previous), "reason": item.reason,
            "actor": actor_name, "created_at": item.created_at}
    if getattr(item, "receipt_packaging", None):
        result["receipt_packaging"] = item.receipt_packaging["packaging"]
    return result


def lot_history_rows(rows, allocations=None):
    if allocations is None:
        allocations = StockLotAllocation.objects.all()
    return rows.prefetch_related(Prefetch("lot_allocations", queryset=allocations.select_related("receipt").order_by("pk")))


def lot_allocations_for_history(row, can_see_cost=False):
    return [
        {"lot_code": allocation.receipt.lot_code if allocation.receipt else None,
         "receipt_id": allocation.receipt.movement_id if allocation.receipt else None,
         "expires_on": allocation.receipt.expires_on if allocation.receipt else None,
         "quantity": str(allocation.quantity),
         **({"unit_cost": None if allocation.unit_cost is None else str(allocation.unit_cost),
             "currency": allocation.currency} if can_see_cost else {})}
        for allocation in row.lot_allocations.all()
    ]


def usage_history_rows(rows, business, start, through):
    zone = ZoneInfo(business.timezone)
    return rows.filter(
        created_at__gte=datetime.combine(start, time.min, tzinfo=zone),
        created_at__lt=datetime.combine(through + timedelta(days=1), time.min, tzinfo=zone),
    ).filter(Q(appointment__isnull=True) | Q(appointment__business=business)).filter(
        Q(kind=StockMovement.Kinds.CONSUMPTION, previous__gt=F("quantity")) |
        Q(kind=StockMovement.Kinds.RETURN, quantity__gt=F("previous")),
    )


def material_history(actor, business, branch, material_id, before, *, receipt_id=None, movement_id=None,
                     purchase_prices=False, usage_period=None):
    from .stock_transfers import receipt_origins

    if purchase_prices and not receipt_cost_visible(actor, business):
        raise PermissionDenied("Financial access is required for purchase prices.")
    if usage_period is not None:
        assert_internal_authority(business)
        if not prepared_demand_allowed(actor, business):
            raise PermissionDenied()
    material = get_object_or_404(StockMaterial, business=business, pk=material_id)
    rows = StockMovement.objects.filter(branch=branch, material=material).select_related("material", "actor")
    if usage_period is not None:
        rows = usage_history_rows(rows, business, *usage_period)
    if purchase_prices:
        rows = rows.filter(kind=StockMovement.Kinds.RECEIPT)
    allocations = None
    if receipt_id is not None:
        receipt = get_object_or_404(StockReceiptDetails, movement_id=receipt_id, movement__branch=branch,
            movement__material=material, movement__lot_tracking=True, movement__kind__in=LOT_STOCK_IN)
        allocations = StockLotAllocation.objects.filter(receipt=receipt)
        rows = rows.filter(Q(pk=receipt_id) | Q(pk__in=allocations.values("movement_id")))
    if movement_id is not None:
        rows = rows.filter(pk=movement_id)
    rows = (rows.filter(pk__lt=before) if before else rows).order_by("-pk")
    packaging = AuditLog.objects.filter(
        business=business, entity_type="StockMovement", entity_id=Cast(OuterRef("pk"), CharField()),
        metadata__kind=RECEIPT_PACKAGING_AUDIT_KIND,
    )
    rows = rows.annotate(receipt_packaging=Subquery(packaging.values("metadata")[:1]))
    if not purchase_prices and receipt_id is None and not lot_tracking_enabled(business):
        return page(rows, movement_item)
    can_see_cost = purchase_prices or receipt_cost_visible(actor, business)
    supplier_available = receipt_suppliers_available()
    if supplier_available:
        rows = rows.select_related("receipt_supplier")
    receipt_audits = AuditLog.objects.filter(
        business=business, entity_type="StockMovement", entity_id=Cast(OuterRef("pk"), CharField()),
    )
    opening = receipt_audits.filter(metadata__kind=RECEIPT_OPENING_AUDIT_KIND)
    rows = rows.annotate(
        expiry_clarified=Exists(receipt_audits.filter(metadata__kind=RECEIPT_EXPIRY_AUDIT_KIND)),
        lot_code_clarified=Exists(receipt_audits.filter(metadata__kind=RECEIPT_LOT_CODE_AUDIT_KIND)),
        supplier_clarified=Exists(receipt_audits.filter(metadata__kind=RECEIPT_SUPPLIER_AUDIT_KIND)),
        receipt_opening=Subquery(opening.values("metadata")[:1]),
    )
    can_update_details = (receipt_details_enabled(business) and catalog_allowed(actor, business, Actions.UPDATE)
                          and not external_authority_enabled(business))

    def render(row):
        item = movement_item(row)
        if row.kind in LOT_STOCK_IN:
            details = getattr(row, "receipt_details", None)
            item["receipt_details"] = {"lot_code": details.lot_code if details else None,
                                       "expires_on": details.expires_on if details else None}
            if row.kind == StockMovement.Kinds.RECEIPT:
                supplier = getattr(row, "receipt_supplier", None) if supplier_available else None
                item["receipt_details"]["supplier_name"] = supplier.name if supplier else None
                if row.lot_tracking:
                    if row.supplier_clarified:
                        item["supplier_clarified"] = True
                    if can_update_details and supplier_available and not item["receipt_details"]["supplier_name"]:
                        item["can_clarify_supplier"] = True
                    if row.expiry_clarified:
                        item["expiry_clarified"] = True
                    if row.lot_code_clarified:
                        item["lot_code_clarified"] = True
                    if can_update_details and not item["receipt_details"]["lot_code"]:
                        item["can_clarify_lot_code"] = True
                    if can_update_details and not item["receipt_details"]["expires_on"]:
                        item["can_clarify_expiry"] = True
                    if row.receipt_opening:
                        item["receipt_opening"] = row.receipt_opening["opening"]
                    elif can_update_details and details and details.expires_on and details.lot_code:
                        item["can_record_receipt_opening"] = True
            if details and row.lot_tracking:
                item["lot_receipt_id"] = row.pk
            if can_see_cost:
                item["receipt_details"]["unit_cost"] = str(details.unit_cost) if details and details.unit_cost is not None else None
                item["receipt_details"]["currency"] = details.currency if details else None
        elif row.kind in {StockMovement.Kinds.COUNT, StockMovement.Kinds.CONSUMPTION, StockMovement.Kinds.RETURN,
                          StockMovement.Kinds.TRANSFER_OUT}:
            item["lot_allocations"] = lot_allocations_for_history(row)
        if receipt_id is not None:
            if row.pk == receipt_id:
                item["lot_delta"] = item["delta"]
            else:
                amount = next(iter(row.lot_allocations.all())).quantity
                item["lot_delta"] = str(-amount if row.quantity < row.previous else amount)
        return item

    result = page(lot_history_rows(rows.select_related("receipt_details"), allocations), render, with_return_origins=True)
    arrivals = [row["id"] for row in result["items"] if row["kind"] == StockMovement.Kinds.TRANSFER_IN]
    origins = receipt_origins(actor, business, branch, material, arrivals)
    for row in result["items"]:
        if row["id"] in origins:
            row["transfer_origin"] = origins[row["id"]]
    return result


def count_lots(business, branch, material_id, after):
    material = get_object_or_404(StockMaterial, business=business, pk=material_id)
    if not lot_tracking_enabled(business):
        return {"items": [], "next": None}
    lots = remaining_lots(material, branch).filter(movement_id__gt=after).order_by("movement_id")
    rows = list(lots[:51])
    return {"items": [{"receipt_id": lot.movement_id, "lot_code": lot.lot_code,
                       "expires_on": lot.expires_on, "quantity": str(lot.remaining)} for lot in rows[:50]],
            "next": rows[49].movement_id if len(rows) > 50 else None}


def quantity_valid(material, quantity):
    if quantity < ZERO or quantity > MAX_QUANTITY:
        raise ValidationError({"quantity": "stock_quantity_out_of_range"})
    if material.unit in WHOLE_UNITS and quantity != quantity.to_integral_value():
        raise ValidationError({"quantity": "stock_whole_quantity"})


def validate_packaging_factor(material, factor):
    quantity_valid(material, factor)
    if factor == ZERO or factor != factor.quantize(Decimal("0.001")):
        raise ValidationError({"units_per_package": "stock_packaging_factor"})


def simulate_purchase(*, actor, business, branch, material_id, quantity, unit_price, delivery_cost,
                      arrival_on, payment_on, expires_on=None):
    assert_catalog(actor, business, Actions.UPDATE)
    assert_branch_access(actor, business, branch, active=True)
    assert_internal_authority(business)
    today = timezone.localdate(timezone=ZoneInfo(business.timezone))
    dates = {"arrival_on": arrival_on, "payment_on": payment_on}
    past = {field: "Select today or a future date." for field, day in dates.items() if day < today}
    if past:
        raise ValidationError(past)
    material = get_object_or_404(with_branch_limits(material_rows(business, branch), branch), pk=material_id)
    quantity_valid(material, quantity)
    current = material.balance or ZERO
    projected = current + quantity
    quantity_valid(material, projected)
    limits = getattr(material, "selected_branch_limits", ())
    maximum = limits[0].maximum if limits else None
    return {
        "current_quantity": str(current),
        "projected_quantity": str(projected),
        "over_maximum": str(max(projected - maximum, ZERO)) if maximum is not None else None,
        "total": format(quantity * unit_price + delivery_cost, "f"),
        "currency": business.currency,
        "arrival_on": arrival_on,
        "payment_on": payment_on,
        "days_to_expiry": (expires_on - arrival_on).days if expires_on is not None else None,
    }


def assert_branch_limits_access(actor, business, branch):
    assert_catalog(actor, business, Actions.UPDATE)
    assert_branch_access(actor, business, branch, active=True)
    assert_internal_authority(business)
    if not branch_limits_available():
        raise InvalidTransition("Stock branch limits are unavailable until their migration is applied.")


@transaction.atomic
def save_branch_limits(*, actor, business, branch, material_id, expected_revision, minimum, maximum):
    assert_branch_limits_access(actor, business, branch)
    material = get_object_or_404(StockMaterial.objects.select_for_update(), business=business, pk=material_id)
    for bound in (minimum, maximum):
        if bound is not None:
            quantity_valid(material, bound)
    if minimum is not None and maximum is not None and minimum > maximum:
        raise ValidationError({"maximum": "stock_limits_order"})

    current = StockMaterialBranchLimits.objects.filter(material=material, branch=branch).first()
    before = branch_limits_data(current)
    if expected_revision != before["revision"]:
        raise StaleStockLimits()
    previous = (current.minimum, current.maximum) if current else (None, None)
    if (minimum, maximum) == previous:
        return CRMCommandResult(data=before, status_code=200, resource=material)

    if current is None:
        current = StockMaterialBranchLimits.objects.create(material=material, branch=branch, minimum=minimum, maximum=maximum)
    else:
        current.minimum = minimum
        current.maximum = maximum
        current.revision += 1
        current.save(update_fields=["minimum", "maximum", "revision"])
    after = branch_limits_data(current)
    write_actor_audit_log(actor=actor, action=AuditLog.Actions.UPDATE, instance=material, business=business,
        metadata={"kind": "stock_material_branch_limits_changed", "branch_id": branch.pk, "before": before, "after": after})
    return CRMCommandResult(data=after, status_code=200, resource=material)


def assert_purchase_packaging_access(actor, business, branch):
    assert_catalog(actor, business, Actions.UPDATE)
    assert_branch_access(actor, business, branch, active=True)
    assert_all_branch_access(actor, business)
    assert_internal_authority(business)
    if not purchase_packaging_available():
        raise InvalidTransition("Purchase packaging is unavailable until its catalog migration is applied.")


@transaction.atomic
def save_purchase_packaging(*, actor, business, branch, material_id, expected_revision, units_per_package):
    assert_purchase_packaging_access(actor, business, branch)
    material = get_object_or_404(StockMaterial.objects.select_for_update(), business=business, pk=material_id)
    if units_per_package is not None:
        validate_packaging_factor(material, units_per_package)
    current = StockMaterialPurchasePackaging.objects.filter(material=material).first()
    before = purchase_packaging_data(current)
    if expected_revision != before["revision"]:
        raise StaleStock()
    if units_per_package == (current.units_per_package if current else None):
        return CRMCommandResult(data=before, status_code=200, resource=material)
    next_revision = expected_revision + 1
    if current is None:
        current = StockMaterialPurchasePackaging.objects.create(material=material, units_per_package=units_per_package)
    else:
        current.units_per_package = units_per_package
        current.revision = next_revision
        current.save(update_fields=["units_per_package", "revision"])
    after = purchase_packaging_data(current)
    write_actor_audit_log(actor=actor, action=AuditLog.Actions.UPDATE, instance=material, business=business,
        metadata={"kind": "stock_purchase_packaging_changed", "branch_id": branch.pk, "before": before, "after": after})
    return CRMCommandResult(data=after, status_code=200, resource=material)


def assert_shared_catalog_edit(actor, business, branch):
    assert_catalog(actor, business, Actions.UPDATE)
    assert_branch_access(actor, business, branch, active=True)
    assert_all_branch_access(actor, business)
    assert_internal_authority(business)


def assert_manufacturer_details_access(actor, business, branch):
    assert_shared_catalog_edit(actor, business, branch)
    if not manufacturer_details_available():
        raise InvalidTransition("Install the manufacturer details schema to edit the material.")


@transaction.atomic
def save_manufacturer_details(*, actor, business, branch, material_id, expected_revision, name, article):
    assert_manufacturer_details_access(actor, business, branch)
    material = get_object_or_404(StockMaterial.objects.select_for_update(), business=business, pk=material_id)
    current = StockMaterialManufacturer.objects.filter(material=material).first()
    before = manufacturer_data(current)
    if expected_revision != before["revision"]:
        raise StaleStock()
    if (name, article) == (before["name"], before["article"]):
        return CRMCommandResult(data=before, status_code=200, resource=material)
    if current is None:
        current = StockMaterialManufacturer.objects.create(material=material, name=name, article=article)
    else:
        current.name = name
        current.article = article
        current.revision += 1
        current.save(update_fields=["name", "article", "revision"])
    after = manufacturer_data(current)
    write_actor_audit_log(actor=actor, action=AuditLog.Actions.UPDATE, instance=material, business=business,
        metadata={"kind": "stock_material_manufacturer_changed", "branch_id": branch.pk, "before": before, "after": after})
    return CRMCommandResult(data=after, status_code=200, resource=material)


def assert_gtin_access(actor, business, branch):
    assert_shared_catalog_edit(actor, business, branch)
    if not gtin_details_available():
        raise InvalidTransition("Install the GTIN schema to edit the material.")


@transaction.atomic
def save_gtin(*, actor, business, branch, material_id, expected_revision, number):
    assert_gtin_access(actor, business, branch)
    if number and not valid_gtin(number):
        raise ValidationError({"number": "stock_invalid_gtin"})
    material = get_object_or_404(StockMaterial.objects.select_for_update(), business=business, pk=material_id)
    current = StockMaterialGTIN.objects.filter(material=material).first()
    before = gtin_data(current)
    if expected_revision != before["revision"]:
        raise StaleStock()
    if number == before["number"]:
        return CRMCommandResult(data=before, status_code=200, resource=material)
    if current is None:
        current = StockMaterialGTIN.objects.create(material=material, number=number)
    else:
        current.number = number
        current.revision += 1
        current.save(update_fields=["number", "revision"])
    after = gtin_data(current)
    write_actor_audit_log(actor=actor, action=AuditLog.Actions.UPDATE, instance=material, business=business,
        metadata={"kind": "stock_material_gtin_changed", "branch_id": branch.pk, "before": before, "after": after})
    return CRMCommandResult(data=after, status_code=200, resource=material)


def assert_storage_instruction_access(actor, business, branch):
    assert_shared_catalog_edit(actor, business, branch)
    if not storage_instruction_available():
        raise InvalidTransition("Install the storage instructions schema to edit the material.")


@transaction.atomic
def save_storage_instruction(*, actor, business, branch, material_id, expected_revision, instructions, source):
    assert_storage_instruction_access(actor, business, branch)
    if bool(instructions) != bool(source):
        field = "source" if instructions else "instructions"
        raise ValidationError({field: "stock_storage_instruction_pair"})
    material = get_object_or_404(StockMaterial.objects.select_for_update(), business=business, pk=material_id)
    current = StockMaterialStorageInstruction.objects.filter(material=material).first()
    before = storage_instruction_data(current)
    if expected_revision != before["revision"]:
        raise StaleStock()
    if (instructions, source) == (before["instructions"], before["source"]):
        return CRMCommandResult(data=before, status_code=200, resource=material)
    if current is None:
        current = StockMaterialStorageInstruction.objects.create(material=material, instructions=instructions, source=source)
    else:
        current.instructions = instructions
        current.source = source
        current.revision += 1
        current.save(update_fields=["instructions", "source", "revision"])
    after = storage_instruction_data(current)
    write_actor_audit_log(actor=actor, action=AuditLog.Actions.UPDATE, instance=material, business=business,
        metadata={"kind": "stock_material_storage_instruction_changed", "branch_id": branch.pk, "before": before, "after": after})
    return CRMCommandResult(data=after, status_code=200, resource=material)


def receipt_quantity(material, kind, line):
    entered = line["quantity"]
    factor = line.get("units_per_package")
    if factor is None:
        return entered
    if kind != StockMovement.Kinds.RECEIPT:
        raise ValidationError({"units_per_package": "stock_packaging_receipt_only"})
    if entered <= ZERO or entered != entered.to_integral_value():
        raise ValidationError({"quantity": "stock_whole_quantity"})
    validate_packaging_factor(material, factor)
    return entered * factor


def add_material(*, actor, business, branch, fields, initial=None, first_receipt_quantity=None, requires_receipt_lot=False):
    assert_catalog(actor, business, Actions.UPDATE)
    assert_branch_access(actor, business, branch, active=True)
    assert_internal_authority(business)
    if initial is not None and first_receipt_quantity is not None:
        raise ValidationError({"first_receipt_quantity": "Select either an opening balance or a first receipt."})
    if requires_receipt_lot and not (receipt_details_enabled(business) and lot_requirements_available()):
        raise ValidationError({"requires_receipt_lot": "stock_lot_requirement_unavailable"})
    sku_key = fields["sku"].casefold()
    try:
        with transaction.atomic():
            material = StockMaterial.objects.create(business=business, sku_key=sku_key, **fields)
            if requires_receipt_lot:
                StockMaterialLotRequirement.objects.create(material=material)
            result = {"id": material.pk}
            if initial is not None:
                quantity_valid(material, initial)
                StockMovement.objects.create(material=material, branch=branch, actor=actor,
                    kind=StockMovement.Kinds.OPENING, previous=ZERO, quantity=initial)
            if first_receipt_quantity is not None:
                receipt = post_movements(actor=actor, business=business, branch=branch, kind=StockMovement.Kinds.RECEIPT,
                    lines=[{"material": material.pk, "quantity": first_receipt_quantity, "revision": 0}])
                result["receipt_id"] = receipt.resource.pk
            write_actor_audit_log(actor=actor, action=AuditLog.Actions.CREATE, instance=material,
                business=business, metadata={"kind": "stock_material", "opening_balance": initial is not None})
    except IntegrityError:
        if sku_key and StockMaterial.objects.filter(business=business, sku_key=sku_key).exists():
            raise ValidationError({"sku": "stock_duplicate_sku"}) from None
        raise
    return CRMCommandResult(data=result, status_code=201, resource=material)


def appointment_for(actor, business, appointment_id, *, for_update=False):
    rows = Appointment.objects.filter(business=business, is_archived=False)
    if for_update:
        rows = rows.select_for_update()
    appointment = get_object_or_404(rows, pk=appointment_id)
    assert_can(actor, business, Resources.APPOINTMENTS, Actions.VIEW, appointment)
    if appointment.branch_id:
        assert_branch_access(actor, business, appointment.branch)
    return appointment


def can_consume(actor, business, appointment):
    return (appointment.branch_id is not None and appointment.branch.is_active and not appointment.branch.archived_at
            and appointment.status not in {Appointment.Statuses.CANCELLED, Appointment.Statuses.NO_SHOW}
            and (appointment.status == Appointment.Statuses.COMPLETED or appointment.start_at <= timezone.now())
            and can(actor, business, Resources.APPOINTMENTS, Actions.UPDATE, appointment).allowed)


def visit_receipt_lots(business, appointment, material_id, after):
    if not lot_requirements_available():
        return {"items": [], "next": None}
    requirement = get_object_or_404(StockMaterialLotRequirement, material_id=material_id, material__business=business)
    day = timezone.localdate(timezone=ZoneInfo(business.timezone))
    receipts = branch_lots(business, appointment.branch).filter(movement__material_id=requirement.material_id)
    lots = receipts.filter(numbered_usable_lot(day), remaining__gt=0)
    if after:
        # A spent receipt can still anchor the next page.
        anchor = get_object_or_404(receipts, pk=after)
        later = Q(expires_on=anchor.expires_on, movement_id__gt=anchor.movement_id)
        if anchor.expires_on is not None:
            later |= Q(expires_on__gt=anchor.expires_on) | Q(expires_on__isnull=True)
        lots = lots.filter(later)
    return page(lots.order_by(*FEFO_ORDER), lambda lot: {"id": lot.pk, "receipt_id": lot.movement_id,
                "lot_code": lot.lot_code, "expires_on": lot.expires_on, "quantity": str(lot.remaining)})


def visit_history(actor, business, appointment, before):
    rows = StockMovement.objects.filter(appointment=appointment, material__business=business,
        branch__in=accessible_branches(actor, business)).select_related("material", "actor")
    rows = (rows.filter(pk__lt=before) if before else rows).order_by("-pk")
    if not lot_tracking_enabled(business):
        return page(rows, movement_item)
    can_see_cost = _receipt_cost_access(actor, business, Actions.VIEW)

    def render(row):
        item = movement_item(row)
        item["lot_allocations"] = lot_allocations_for_history(row, can_see_cost)
        if can_see_cost:
            costs = [allocation for allocation in row.lot_allocations.all() if allocation.unit_cost is not None]
            item["cost_status"] = ("known" if costs and len(costs) == len(item["lot_allocations"])
                                   else "partial" if costs else "unknown")
            sign = -1 if row.kind == StockMovement.Kinds.RETURN else 1
            item["recorded_cost"] = str(sign * sum((allocation.quantity * allocation.unit_cost for allocation in costs), ZERO)) if costs else None
        return item

    return page(lot_history_rows(rows), render, with_return_origins=True)


@transaction.atomic
def post_movements(*, actor, business, branch, kind, lines, reason="", appointment_id=None, preparation_token=None):
    if not lines or len(lines) > 50:
        raise ValidationError({"lines": "stock_invalid_material"})
    preparation = None
    if appointment_id is not None:
        if kind != StockMovement.Kinds.CONSUMPTION:
            raise ValidationError({"kind": "Invalid appointment movement."})
        appointment = appointment_for(actor, business, appointment_id, for_update=True)
        if not can_consume(actor, business, appointment) or appointment.branch_id != branch.pk:
            raise PermissionDenied()
        if preparation_token:
            from apps.scheduling.booking_preparation import Kind, consume_booking_preparation

            preparation = consume_booking_preparation(actor=actor, appointment=appointment, token=preparation_token, kind=Kind.MATERIALS)
    else:
        if preparation_token:
            raise ValidationError({"preparation_token": "Select an appointment."})
        if kind not in {StockMovement.Kinds.COUNT, StockMovement.Kinds.RECEIPT}:
            raise ValidationError({"kind": "Invalid stock movement."})
        assert_catalog(actor, business, Actions.UPDATE)
        assert_branch_access(actor, business, branch, active=True)
    assert_internal_authority(business)
    assert_receipt_details(actor, business, kind, lines)

    ids = [line["material"] for line in lines]
    if len(ids) != len(set(ids)):
        raise ValidationError({"lines": "stock_duplicate_material"})
    materials = {item.pk: item for item in StockMaterial.objects.select_for_update().filter(business=business, pk__in=ids).order_by("pk")}
    if len(materials) != len(ids):
        raise ValidationError({"lines": "stock_invalid_material"})
    required_lots = set()
    if lot_requirements_available():
        required_lots = set(StockMaterialLotRequirement.objects.filter(material_id__in=ids).values_list("material_id", flat=True))
    movements = []
    tracked = lot_tracking_enabled(business)
    for line in lines:
        material = materials[line["material"]]
        track_movement = tracked or material.pk in required_lots
        if kind == StockMovement.Kinds.CONSUMPTION:
            if material.pk in required_lots and line.get("confirmed_receipt") is None:
                raise ValidationError({"lines": "stock_confirmed_lot_required"})
            if material.pk not in required_lots and line.get("confirmed_receipt") is not None:
                raise ValidationError({"lines": "stock_confirmed_lot_unavailable"})
        last = StockMovement.objects.filter(branch=branch, material=material).order_by("-pk").first()
        if (last.pk if last else 0) != line["revision"]:
            raise StaleStock()
        previous = last.quantity if last else ZERO
        entered = receipt_quantity(material, kind, line)
        quantity_valid(material, entered)
        if kind != StockMovement.Kinds.COUNT and entered == ZERO:
            raise ValidationError({"lines": "stock_positive_quantity"})
        if kind == StockMovement.Kinds.COUNT:
            quantity = entered
        elif kind == StockMovement.Kinds.RECEIPT:
            quantity = previous + entered
        else:
            if entered > previous:
                raise ValidationError({"lines": "stock_insufficient"})
            quantity = previous - entered
        quantity_valid(material, quantity)
        if line.get("lot_removals"):
            if not track_movement or kind != StockMovement.Kinds.COUNT or previous <= quantity or not reason.strip():
                raise ValidationError({"lines": "stock_invalid_lot_count"})
            for removal in line["lot_removals"]:
                quantity_valid(material, removal["quantity"])
        movements.append(StockMovement(material=material, branch=branch, appointment_id=appointment_id, actor=actor,
            kind=kind, previous=previous, quantity=quantity, reason=reason, lot_tracking=track_movement))
    items = StockMovement.objects.bulk_create(movements)
    details = []
    suppliers = []
    for item, line in zip(items, lines, strict=True):
        data = dict(line.get("receipt_details") or {})
        supplier_name = data.pop("supplier_name", None)
        if supplier_name:
            suppliers.append(StockReceiptSupplier(movement=item, name=supplier_name))
        if data:
            details.append(StockReceiptDetails(movement=item, currency="KZT" if data.get("unit_cost") is not None else None, **data))
    if suppliers:
        if not receipt_suppliers_available():
            raise InvalidTransition("Receipt supplier storage is unavailable.")
        StockReceiptSupplier.objects.bulk_create(suppliers)
    if details:
        StockReceiptDetails.objects.bulk_create(details)
    for item, line in zip(items, lines, strict=True):
        if "units_per_package" in line:
            item.receipt_packaging = {"kind": RECEIPT_PACKAGING_AUDIT_KIND, "branch_id": branch.pk,
                "packaging": {"package_count": int(line["quantity"]), "units_per_package": str(line["units_per_package"])}}
            write_actor_audit_log(actor=actor, action=AuditLog.Actions.UPDATE, instance=item, business=business,
                                  metadata=item.receipt_packaging)
    if any(item.lot_tracking and item.previous > item.quantity for item in items):
        day = timezone.localdate(timezone=ZoneInfo(business.timezone))
        allocations = [allocation for item, line in zip(items, lines, strict=True)
                       if item.lot_tracking and item.previous > item.quantity
                       for allocation in plan_lot_allocations(item, day, line.get("lot_removals", ()),
                           requires_lot=item.material_id in required_lots, confirmed_receipt=line.get("confirmed_receipt"))]
        if allocations:
            StockLotAllocation.objects.bulk_create(allocations)
    audit = write_actor_audit_log(actor=actor, action=AuditLog.Actions.UPDATE, instance=items[0], business=business,
        metadata={"kind": f"stock_{kind}", "branch_id": branch.pk, "movement_ids": [item.pk for item in items]})
    if preparation and "kit" in preparation:
        write_actor_audit_log(actor=actor, action=AuditLog.Actions.UPDATE, instance=appointment, business=business,
            metadata={"kind": "stock_service_kit_consumption", "branch_id": branch.pk, "kit": preparation["kit"],
                "prepared": preparation["lines"], "actual": [
                    {"material": item.material_id, "quantity": str(item.previous - item.quantity), "movement": item.pk}
                    for item in items
                ]})
    if kind == StockMovement.Kinds.CONSUMPTION and receipt_details_enabled(business):
        record_consumption_delivery(business=business, movements=items, audit=audit)
    return CRMCommandResult(data={"items": [movement_item(item) for item in items]}, status_code=201, resource=items[0])


def idempotent_stock_command(*, actor, business, action, key, payload, operation):
    if not key:
        raise ValidationError({"idempotency_key": "This header is required."})
    return run_idempotent_crm_command(actor=actor, business=business, action=f"stock.{action}",
        idempotency_key=key, payload=payload, operation=operation)
