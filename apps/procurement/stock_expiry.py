"""Read the expiry of traceable inventory received by a branch."""
from datetime import timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

from django.db.models import Case, CharField, Count, DecimalField, ExpressionWrapper, F, Max, OuterRef, Q, Subquery, Sum, Value, When
from django.db.models.fields.json import KeyTextTransform
from django.db.models.functions import Cast
from django.utils import timezone
from rest_framework.exceptions import APIException, PermissionDenied, ValidationError

from apps.businesses.access import Actions
from apps.core.idempotency import canonical_request_hash
from apps.core.models import AuditLog

from . import stock
from .stock_lots import branch_remaining_lots, numbered_usable_lot
from .stock_models import StockMovement


EXPIRY_WINDOWS = (1, 7, 14, 30, 60, 90)
EXPIRY_STATES = ("expired", "expiring", "later", "unknown")
PRICE_STATES = ("known", "missing")
MAX_EXPORT_ROWS = 2000


class ExpiryChanged(APIException):
    status_code = 409
    default_detail = "Refresh the expiry report before downloading."


def _revision(business, branch, window, state, price, supplier, restricted, lot_missing, today, can_see_cost, totals):
    movements = StockMovement.objects.filter(branch=branch, material__business=business).aggregate(
        latest=Max("id"), count=Count("id"),
    )
    scope = [business.pk, branch.pk, window, state, today, can_see_cost, totals, movements]
    expiry_edit = AuditLog.objects.filter(
        business=business, entity_type="StockMovement", metadata__branch_id=branch.pk,
        metadata__kind__in=(stock.RECEIPT_EXPIRY_AUDIT_KIND, stock.RECEIPT_OPENING_AUDIT_KIND,
                            stock.RECEIPT_LOT_CODE_AUDIT_KIND, stock.RECEIPT_SUPPLIER_AUDIT_KIND),
    ).aggregate(latest=Max("id"))["latest"]
    if expiry_edit is not None:
        scope.append({"expiry_edit": expiry_edit})
    if price:
        scope.append(price)
    if supplier:
        scope.append({"supplier": supplier})
    if restricted:
        scope.append({"restricted": True})
    if lot_missing:
        scope.append({"lot_missing": True})
    return canonical_request_hash(scope)


def expiry_report(actor, business, branch, *, window, state, after, price="", supplier="",
                  restricted=False, lot_missing=False, export_revision=None):
    stock.assert_catalog(actor, business, Actions.VIEW)
    stock.assert_internal_authority(business)
    can_see_cost = stock.receipt_cost_visible(actor, business)
    if price and not can_see_cost:
        raise PermissionDenied("The receipt price filter requires access to stock costs.")
    today = timezone.localdate(timezone=ZoneInfo(business.timezone))
    cutoff = today + timedelta(days=window)
    conditions = {
        "expired": Q(expires_on__lt=today),
        "expiring": Q(expires_on__range=(today, cutoff)),
        "later": Q(expires_on__gt=cutoff),
        "unknown": Q(expires_on__isnull=True),
    }
    rows = branch_remaining_lots(business, branch)
    lot_known = Q(lot_code__isnull=False) & ~Q(lot_code="")
    if lot_missing:
        rows = rows.filter(~lot_known)
    supplier_available = stock.receipt_suppliers_available()
    supplier_applies = Q(movement__kind=StockMovement.Kinds.RECEIPT)
    supplier_known = Q(movement__receipt_supplier__name__isnull=False) & ~Q(movement__receipt_supplier__name="")
    if supplier:
        if not supplier_available:
            raise ValidationError({"supplier": "Supplier data is unavailable."})
        rows = rows.filter(supplier_applies & ~supplier_known)
    if restricted:
        blocked = conditions["expired"]
        if stock.lot_requirements_available():
            blocked |= Q(movement__material__lot_requirement__isnull=False) & ~numbered_usable_lot(today)
        rows = rows.filter(blocked)
    conditions_count = {name: Count("pk", filter=condition) for name, condition in conditions.items()}
    risk = conditions["expired"] | conditions["expiring"]
    fields = {}
    price_scope = conditions[state] if state else Q()
    quality_scope = price_scope & Q(unit_cost__isnull=price == "missing") if price else price_scope
    known_fields = {
        "lot_code": lot_known,
        "expiry": Q(expires_on__isnull=False),
    }
    if can_see_cost:
        known_fields["price"] = Q(unit_cost__isnull=False)
        fields = {
            "priced_risk_lots": Count("pk", filter=risk & Q(unit_cost__isnull=False)),
            "known_risk_cost": Sum(ExpressionWrapper(F("remaining") * F("unit_cost"),
                output_field=DecimalField(max_digits=30, decimal_places=7)), filter=risk),
            "known_prices": Count("pk", filter=price_scope & Q(unit_cost__isnull=False)),
            "missing_prices": Count("pk", filter=price_scope & Q(unit_cost__isnull=True)),
        }
    quality_counts = {f"quality_{name}": Count("pk", filter=quality_scope & predicate)
                      for name, predicate in known_fields.items()}
    if supplier_available:
        quality_counts["quality_supplier"] = Count("pk", filter=quality_scope & supplier_applies & supplier_known)
        quality_counts["quality_supplier_applicable"] = Count("pk", filter=quality_scope & supplier_applies)
    totals = rows.aggregate(**conditions_count, **fields, **quality_counts, quality_lots=Count("pk", filter=quality_scope))
    if can_see_cost and totals["known_risk_cost"] is not None:
        totals["known_risk_cost"] = str(totals["known_risk_cost"].quantize(Decimal("0.01")))
    coverage = ({"known": totals.pop("known_prices"), "missing": totals.pop("missing_prices")}
                if can_see_cost else {})
    selected_count = totals.pop("quality_lots")
    quality_fields = {name: {"known": totals.pop(f"quality_{name}"), "applicable": selected_count}
                      for name in known_fields}
    if supplier_available:
        quality_fields["supplier"] = {"known": totals.pop("quality_supplier"),
                                      "applicable": totals.pop("quality_supplier_applicable")}
    quality = {"fields": quality_fields, "known": sum(field["known"] for field in quality_fields.values()),
               "applicable": sum(field["applicable"] for field in quality_fields.values())}
    snapshot = totals | {"quality": quality}
    version = _revision(business, branch, window, state, price, supplier, restricted, lot_missing,
                        today, can_see_cost, snapshot)
    available = selected_count <= MAX_EXPORT_ROWS
    selected = rows.filter(quality_scope)
    opening = AuditLog.objects.filter(business=business, entity_type="StockMovement",
        entity_id=Cast(OuterRef("movement_id"), CharField()), metadata__branch_id=branch.pk,
        metadata__kind=stock.RECEIPT_OPENING_AUDIT_KIND).order_by("-pk")
    ordered = selected.annotate(opened_on=Subquery(opening.annotate(
        opened_on=KeyTextTransform.from_lookup("metadata__opening__opened_on"),
    ).values("opened_on")[:1]), expiry_state=Case(
        *(When(condition, then=Value(name)) for name, condition in conditions.items()),
        output_field=CharField(),
    )).select_related("movement__material").order_by("pk")
    if supplier_available:
        ordered = ordered.select_related("movement__receipt_supplier")
    if not can_see_cost:
        ordered = ordered.defer("unit_cost", "currency")

    def render(lot):
        material = lot.movement.material
        row = {"receipt_id": lot.movement_id, "material": material.name, "sku": material.sku,
               "unit": material.unit, "lot_code": lot.lot_code, "expires_on": lot.expires_on,
               "state": lot.expiry_state, "quantity": str(lot.remaining),
               "is_receipt": lot.movement.kind == StockMovement.Kinds.RECEIPT, "opened_on": lot.opened_on}
        if restricted:
            row["restriction"] = "expired" if lot.expiry_state == "expired" else "required_lot_missing"
        if can_see_cost:
            row["unit_cost"] = str(lot.unit_cost) if lot.unit_cost is not None else None
        if supplier_available:
            source = getattr(lot.movement, "receipt_supplier", None)
            row["supplier_name"] = source.name if source and source.name else None
            if lot.movement.kind != StockMovement.Kinds.RECEIPT:
                row.update(supplier_status="not_applicable", supplier_name=None)
            else:
                row["supplier_status"] = "known" if row["supplier_name"] else "missing"
        return row

    context = {"today": today, "cutoff": cutoff, "totals": totals, "currency": "KZT" if can_see_cost else None,
               "revision": version, "export_available": available, "quality": quality, "supplier_available": supplier_available}
    if restricted:
        context["restricted"] = True
    if can_see_cost:
        context["cost_coverage"] = coverage
    if export_revision is not None:
        if version != export_revision:
            raise ExpiryChanged()
        if not available:
            raise ValidationError({"state": "Narrow the expiry filter to export at most 2000 lots."})
        items = [render(row) for row in ordered[:MAX_EXPORT_ROWS + 1]]
        latest_cost_access = stock.receipt_cost_visible(actor, business)
        if len(items) > MAX_EXPORT_ROWS or _revision(business, branch, window, state, price, supplier,
                                                     restricted, lot_missing, today, latest_cost_access, snapshot) != version:
            raise ExpiryChanged()
        stock.assert_catalog(actor, business, Actions.VIEW)
        stock.branch_for(actor, business, branch.pk)
        return context | {"items": items}
    return stock.page(ordered.filter(pk__gt=after), render) | context
