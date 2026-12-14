"""Verified material expenses and returns by visit, preserving unknown lot prices."""
from collections import defaultdict
from decimal import Decimal
from zoneinfo import ZoneInfo

from django.db.models import Count, Exists, OuterRef, Prefetch, Q, Sum

from apps.analytics.manual_finance import ACCRUAL_KINDS, ACCRUAL_REDUCTIONS, business_period
from apps.payments.journal_report import journal_visit_scope, posted_journal_facts
from apps.scheduling.models import AppointmentResource
from .stock_lots import return_origins
from .stock_models import LOT_STOCK_IN, StockLotAllocation, StockMovement
from .visit_material_usage import visit_material_usage


MAX_MOVEMENTS = 1500
ZERO = Decimal("0.00")


def add_visit_revenue(business, rows, *, start, end, branch):
    if not rows:
        return
    charges = Q(kind__in=ACCRUAL_KINDS)
    reversals = Q(kind__in=ACCRUAL_REDUCTIONS)
    scope = posted_journal_facts(business, start=start, end=end, branch=branch).filter(charges | reversals)
    amounts = journal_visit_scope(scope, business).filter(
        source_visit_id__in={row["visit"] for row in rows},
        branch_id__in={row["branch"] for row in rows},
    ).order_by().values("source_visit_id", "branch_id").annotate(
        charges=Sum("amount", filter=charges), reversals=Sum("amount", filter=reversals), facts=Count("pk"),
    )
    by_visit = {(row["source_visit_id"], row["branch_id"]): row for row in amounts}
    for row in rows:
        amount = by_visit.get((row["visit"], row["branch"]))
        row["recognized_revenue"] = format((amount["charges"] or ZERO) - (amount["reversals"] or ZERO), ".2f") if amount else None
        row["revenue_fact_count"] = amount["facts"] if amount else 0


def _parts(row):
    sign = -1 if row.kind == StockMovement.Kinds.RETURN else 1
    quantity = sign * (row.previous - row.quantity)
    allocations = list(row.lot_allocations.all())
    allocated = sum((lot.quantity for lot in allocations), ZERO)
    if quantity <= ZERO or allocated > quantity:
        return [{"quantity": None, "lot": None, "receipt": None, "unit_cost": None, "cost": None}]
    parts = []
    for lot in allocations:
        # A corrupt reference never exposes a receipt from another location or item.
        receipt = (lot.receipt if lot.receipt_id and lot.receipt.movement.kind in LOT_STOCK_IN
                   and lot.receipt.movement.branch_id == row.branch_id
                   and lot.receipt.movement.material_id == row.material_id else None)
        cost = lot.unit_cost if receipt is not None and lot.currency == "KZT" else None
        parts.append({"quantity": str(sign * lot.quantity), "lot": receipt.lot_code if receipt else None,
                      "receipt": receipt.movement_id if receipt else None,
                      "unit_cost": str(cost) if cost is not None else None,
                      "cost": format(sign * cost * lot.quantity, "f") if cost is not None else None})
    left = quantity - allocated
    if left > ZERO:
        parts.append({"quantity": str(sign * left), "lot": None, "receipt": None, "unit_cost": None, "cost": None})
    return parts


def material_visit_costs(business, *, start, end, branch, visit, status, client=None, specialist=None,
                         service=None, room=None):
    start_at, end_at = business_period(business, start, end)
    scope = StockMovement.objects.filter(
        kind__in=(StockMovement.Kinds.CONSUMPTION, StockMovement.Kinds.RETURN),
        created_at__gte=start_at, created_at__lt=end_at,
        material__business=business, branch__business=business, appointment__business=business,
    )
    if branch is not None:
        scope = scope.filter(branch_id=branch)
    if visit is not None:
        scope = scope.filter(appointment_id=visit)
    if client is not None:
        scope = scope.filter(appointment__client_id=client, appointment__client__business=business)
    if specialist is not None:
        scope = scope.filter(Q(appointment__resource_id=specialist) | Q(appointment__second_resource_id=specialist))
    if service is not None:
        scope = scope.filter(appointment__service_id=service)
    if room is not None:
        reservation = AppointmentResource.objects.filter(appointment_id=OuterRef("appointment_id"), resource_id=room)
        scope = scope.filter(Q(appointment__second_room_id=room) | Exists(reservation))
    lots = StockLotAllocation.objects.select_related("receipt__movement").order_by("pk")
    movements = list(scope.select_related("material").prefetch_related(Prefetch("lot_allocations", queryset=lots))
                     .order_by("-created_at", "-pk")[:MAX_MOVEMENTS + 1])
    if len(movements) > MAX_MOVEMENTS:
        return {"state": "too_many", "limit": MAX_MOVEMENTS}
    zone = ZoneInfo(business.timezone)
    visits = defaultdict(list)
    origins = return_origins(movements)
    for movement in movements:
        day = movement.created_at.astimezone(zone).date().isoformat()
        for part in _parts(movement):
            visits[(movement.appointment_id, movement.branch_id)].append(part | {
                "movement": movement.pk, "material_id": movement.material_id, "material": movement.material.name,
                "unit": movement.material.unit, "date": day,
                "kind": movement.kind, "source_movement": origins.get(movement.pk),
            })
    rows = []
    for (appointment, location), parts in visits.items():
        known = [Decimal(part["cost"]) for part in parts if part["cost"] is not None]
        completeness = "known" if len(known) == len(parts) else "partial" if known else "unknown"
        if status is not None and status != completeness:
            continue
        rows.append({"visit": appointment, "branch": location, "status": completeness, "parts": parts,
                     "known_cost": format(sum(known, ZERO), "f") if known else None})
    costs = [Decimal(row["known_cost"]) for row in rows if row["known_cost"] is not None]
    return {
        "state": "ready", "coverage": "issued_and_returned_materials" if origins else "issued_materials_only", "rows": rows,
        "known_cost": format(sum(costs, ZERO), "f") if costs else None,
        "incomplete_visits": len({row["visit"] for row in rows if row["status"] != "known"}),
    }


def add_period_usage(payload):
    """Enrich only the selected financial report, before its revision is calculated."""
    for row in payload["rows"]:
        # Quantities belong to the selected movements, not the lifetime of the visit.
        # A return whose issue falls outside the selection cannot prove net usage.
        row["period_usage"] = [
            {"material_id": item["material_id"], "unit": item["unit"],
             "quantity": format(item["actual_quantity"], "f") if item["actual_quantity"] is not None else None}
            for item in visit_material_usage([row])
        ]

    if not payload["rows"]:
        status = None
    elif payload["known_cost"] is None:
        status = "unknown"
    elif payload["incomplete_visits"]:
        status = "partial"
    else:
        status = "known"
    payload["cost_status"] = status
    payload["total_cost"] = payload["known_cost"] if status == "known" else None
