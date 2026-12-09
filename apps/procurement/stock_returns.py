"""Return a confirmed physical quantity to its original receipt lot."""
from zoneinfo import ZoneInfo

from django.db import connection, transaction
from django.db.models import F, Sum
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.businesses.access import Actions
from apps.businesses.models import Business
from apps.core.audit import write_actor_audit_log
from apps.core.domain_errors import InvalidTransition
from apps.core.idempotency import CRMCommandResult
from apps.core.models import AuditLog
from apps.payments.period_models import FinancialPeriod

from . import stock
from .stock_models import LOT_STOCK_IN, StockLotAllocation, StockMaterial, StockMovement, StockReturnSource


def may_return(actor, business, appointment):
    return (stock.receipt_details_enabled(business)
            and stock.catalog_allowed(actor, business, Actions.UPDATE)
            and stock.can_consume(actor, business, appointment))


def assert_return_access(actor, business, appointment):
    if not may_return(actor, business, appointment):
        raise PermissionDenied()


def schema_available():
    return StockReturnSource._meta.db_table in connection.introspection.table_names()


def _sources(appointment):
    return StockLotAllocation.objects.filter(
        movement__appointment=appointment, movement__kind=StockMovement.Kinds.CONSUMPTION,
        movement__material__business_id=appointment.business_id, movement__branch_id=appointment.branch_id,
        movement__lot_tracking=True, receipt__movement__kind__in=LOT_STOCK_IN,
        receipt__movement__lot_tracking=True, receipt__movement__material_id=F("movement__material_id"),
        receipt__movement__branch_id=F("movement__branch_id"),
    ).select_related("receipt__movement", "movement__material").annotate(
        returned=Sum(F("returns__movement__quantity") - F("returns__movement__previous")),
    )


def _day(business):
    return timezone.localdate(timezone=ZoneInfo(business.timezone))


def options(business, appointment, movement_id):
    if not schema_available():
        raise InvalidTransition("Stock return schema must be installed.")
    get_object_or_404(StockMovement, pk=movement_id, appointment=appointment, kind=StockMovement.Kinds.CONSUMPTION,
                      branch_id=appointment.branch_id, material__business=business)
    day = _day(business)
    items = []
    for source in _sources(appointment).filter(movement_id=movement_id).order_by("pk"):
        remainder = source.quantity - (source.returned or stock.ZERO)
        if remainder > stock.ZERO and (source.receipt.expires_on is None or source.receipt.expires_on >= day):
            items.append({"id": source.pk, "lot_code": source.receipt.lot_code, "receipt_id": source.receipt.movement_id,
                          "expires_on": source.receipt.expires_on, "remaining": str(remainder)})
    return {"items": items}


@transaction.atomic
def post_return(*, actor, business, appointment_id, source_id, quantity, reason, physically_confirmed):
    if not schema_available():
        raise InvalidTransition("Stock return schema must be installed.")
    Business.objects.select_for_update(no_key=True).get(pk=business.pk)
    appointment = stock.appointment_for(actor, business, appointment_id, for_update=True)
    assert_return_access(actor, business, appointment)
    stock.assert_internal_authority(business)
    if not physically_confirmed or not reason.strip():
        raise ValidationError({"physically_confirmed": "Confirm that the material was physically returned and is suitable for stock."})
    source = get_object_or_404(_sources(appointment), pk=source_id)
    material = StockMaterial.objects.select_for_update().get(pk=source.movement.material_id, business=business)
    day = _day(business)
    if FinancialPeriod.objects.filter(business=business, closed_at__isnull=False, start__lte=day, end__gt=day).exists():
        raise InvalidTransition("Stock returns require a current open posting date.")
    if source.receipt.expires_on is not None and source.receipt.expires_on < day:
        raise InvalidTransition("An expired lot cannot be returned to usable stock.")
    stock.quantity_valid(material, quantity)
    if quantity <= stock.ZERO:
        raise ValidationError({"quantity": "stock_positive_quantity"})
    if quantity > source.quantity - (source.returned or stock.ZERO):
        raise InvalidTransition("The quantity exceeds the remaining issued quantity.")
    last = StockMovement.objects.filter(branch_id=appointment.branch_id, material=material).latest("pk")
    balance = last.quantity + quantity
    stock.quantity_valid(material, balance)
    movement = StockMovement.objects.create(
        material=material, branch_id=appointment.branch_id, appointment=appointment, actor=actor,
        kind=StockMovement.Kinds.RETURN, previous=last.quantity, quantity=balance, reason=reason, lot_tracking=True,
    )
    StockReturnSource.objects.create(movement=movement, source=source)
    StockLotAllocation.objects.create(
        movement=movement, receipt=source.receipt, quantity=quantity, unit_cost=source.unit_cost, currency=source.currency,
    )
    write_actor_audit_log(actor=actor, business=business, instance=movement, action=AuditLog.Actions.CREATE,
        metadata={"kind": "stock_return", "source_movement": source.movement_id, "source_lot": source.receipt.movement_id,
                  "physically_confirmed": True})
    return CRMCommandResult(data=stock.movement_item(movement), status_code=201, resource=movement)
