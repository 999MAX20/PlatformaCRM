"""Planned material quantities from explicitly prepared, confirmed bookings."""
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, time, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

from django.db.models import F, OuterRef, Subquery, Sum
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied

from apps.branches.access import assert_branch_access
from apps.businesses.access import Actions
from apps.scheduling.booking_preparation import prepared_materials_match
from apps.scheduling.models import Appointment, AppointmentBookingPreparation

from . import stock, stock_transfers
from .dental_access import can_author_request
from .stock_models import StockMovement


@dataclass
class PreparedQuantity:
    known: Decimal = stock.ZERO
    known_records: int = 0
    missing_records: int = 0

    def add(self, amount):
        if amount in (None, ""):
            self.missing_records += 1
        else:
            self.known += Decimal(amount)
            self.known_records += 1

    def item(self, material):
        available = material.numbered_quantity if material.requires_receipt_lot else getattr(material, "usable", material.balance)
        usable_today = max(available or stock.ZERO, stock.ZERO)
        expiring = min(usable_today, max(material.expiring_quantity, stock.ZERO))
        shortfall = max(self.known - usable_today, stock.ZERO) if self.known_records else None
        inbound = material.visible_inbound_quantity
        issued, returned = material.history_issued, material.history_returned
        return {"material": material.pk, "name": material.name, "sku": material.sku, "unit": material.unit,
                "known_quantity": format(self.known, "f") if self.known_records else None,
                "known_records": self.known_records, "missing_records": self.missing_records,
                "usable_today": format(usable_today, ".3f"),
                "expiring_quantity": format(expiring, ".3f"),
                "visible_inbound_quantity": format(inbound, ".3f") if inbound is not None else None,
                "history_issued_quantity": format(issued, ".3f") if issued is not None else None,
                "history_returned_quantity": format(returned, ".3f") if returned is not None else None,
                "known_shortfall_today": format(shortfall, ".3f") if shortfall is not None else None}


def _with_usage_history(catalog, business, branch, start, through):
    movements = stock.usage_history_rows(StockMovement.objects.filter(branch=branch, material_id=OuterRef("pk")),
                                         business, start, through).order_by().values("material_id")
    issued = movements.filter(kind=StockMovement.Kinds.CONSUMPTION).annotate(
        total=Sum(F("previous") - F("quantity")),
    ).values("total")
    returned = movements.filter(kind=StockMovement.Kinds.RETURN).annotate(
        total=Sum(F("quantity") - F("previous")),
    ).values("total")
    return catalog.annotate(history_issued=Subquery(issued), history_returned=Subquery(returned))


def prepared_demand(actor, business, branch, *, days, after):
    stock.assert_catalog(actor, business, Actions.VIEW)
    assert_branch_access(actor, business, branch, active=True)
    stock.assert_internal_authority(business)
    if not stock.prepared_demand_allowed(actor, business):
        raise PermissionDenied()

    now = timezone.now()
    zone = ZoneInfo(business.timezone)
    start = now.astimezone(zone).date()
    until = start + timedelta(days=days)
    through = until - timedelta(days=1)
    end = datetime.combine(until, time.min, tzinfo=zone)
    preparation = AppointmentBookingPreparation.objects.filter(
        appointment_id=OuterRef("pk"), kind=AppointmentBookingPreparation.Kind.MATERIALS,
    ).values("payload")[:1]
    appointments = Appointment.objects.filter(
        business=business, branch=branch, status=Appointment.Statuses.CONFIRMED, is_archived=False,
        start_at__gte=now, start_at__lt=end,
    ).annotate(material_preparation=Subquery(preparation)).order_by().values_list("service_id", "material_preparation")
    unprepared = review = prepared = 0
    totals = defaultdict(PreparedQuantity)
    for service_id, payload in appointments.iterator():
        if payload is None:
            unprepared += 1
            continue
        if not prepared_materials_match(payload, branch_id=branch.pk, service_id=service_id):
            review += 1
            continue
        prepared += 1
        for line in payload["lines"]:
            totals[line["material"]].add(line["quantity"])

    catalog = stock.material_rows(business, branch, after=after).filter(pk__in=totals)
    if stock.lot_tracking_enabled(business):
        catalog = stock.with_usable_quantity(catalog, business, branch, day=start)
    catalog = stock.with_numbered_quantity(catalog, business, branch, day=start)
    catalog = stock.with_expiring_quantity(catalog, branch, start, through)
    catalog = stock_transfers.with_visible_inbound_quantity(catalog, actor, business, branch, start)
    history_start = start - timedelta(days=days)
    history_through = start - timedelta(days=1)
    catalog = _with_usage_history(catalog, business, branch, history_start, history_through)
    result = stock.page(catalog, lambda material: totals[material.pk].item(material))
    return result | {"from": start.isoformat(), "through": through.isoformat(),
                     "history_from": history_start.isoformat(), "history_through": history_through.isoformat(),
                     "can_request_purchase": can_author_request(actor, business, branch),
                     "prepared": prepared, "unprepared": unprepared, "review": review}
