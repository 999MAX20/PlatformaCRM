"""Preserve a lot balance and observations without changing the stock ledger."""
from django.db import connection, transaction
from django.db.models import Exists, F, OuterRef, Subquery
from django.shortcuts import get_object_or_404

from apps.branches.access import assert_branch_access
from apps.businesses.access import Actions
from apps.core.audit import write_actor_audit_log
from apps.core.domain_errors import InvalidTransition
from apps.core.idempotency import CRMCommandResult
from apps.core.models import AuditLog

from . import stock
from .stock_count_models import StockCountDraft, StockCountObservation
from .stock_lots import branch_lots
from .stock_models import LOT_STOCK_IN, StockMaterial, StockMovement


TABLES = {model._meta.db_table for model in (StockCountDraft, StockCountObservation)}


def available():
    return TABLES <= set(connection.introspection.table_names())


def require_schema():
    if not available():
        raise InvalidTransition("Install the stock-count schema to open count drafts.")


def _actor_name(user):
    return user.full_name or user.get_full_name()


def _movement_revision(branch):
    return Subquery(StockMovement.objects.filter(branch=branch, material_id=OuterRef("movement__material_id"))
                    .order_by("-pk").values("pk")[:1])


def _snapshot_lots(business, branch):
    untracked = StockMovement.objects.filter(
        branch=branch, material_id=OuterRef("movement__material_id"),
        pk__gt=OuterRef("movement_id"), lot_tracking=False, quantity__lt=F("previous"),
    )
    return branch_lots(business, branch).annotate(
        current_movement=_movement_revision(branch), untracked_removal=Exists(untracked),
    )


def _branch_drafts(business, branch):
    return StockCountDraft.objects.filter(
        receipt__movement__material__business=business,
        receipt__movement__branch=branch, receipt__movement__kind__in=LOT_STOCK_IN,
        receipt__movement__lot_tracking=True, snapshot_movement__branch=branch,
        snapshot_movement__material_id=F("receipt__movement__material_id"),
    ).select_related("receipt__movement")


def _drafts(business, branch, material_id):
    return _branch_drafts(business, branch).filter(receipt__movement__material_id=material_id).select_related("created_by")


def _summary(draft):
    return {
        "id": draft.pk, "state": "draft", "receipt": draft.receipt.movement_id, "lot_code": draft.receipt.lot_code,
        "snapshot_movement": draft.snapshot_movement_id, "snapshot_quantity": str(draft.snapshot_quantity),
        "created_at": draft.created_at, "created_by": _actor_name(draft.created_by),
    }


def list_drafts(business, branch, material_id, before):
    rows = _drafts(business, branch, material_id).order_by("-pk")
    if before is not None:
        rows = rows.filter(pk__lt=before)
    return stock.page(rows, _summary)


def review_discrepancies(business, branch, before):
    last = StockCountObservation.objects.filter(draft_id=OuterRef("pk")).order_by("-revision")
    current = StockMovement.objects.filter(branch=branch, material_id=OuterRef("receipt__movement__material_id")).order_by("-pk")
    rows = _branch_drafts(business, branch).select_related("receipt__movement__material").annotate(
        observed_quantity=Subquery(last.values("quantity")[:1]),
        observed_at=Subquery(last.values("created_at")[:1]),
        current_movement_id=Subquery(current.values("pk")[:1]),
    ).filter(observed_quantity__isnull=False).exclude(observed_quantity=F("snapshot_quantity")).order_by("-pk")
    if before is not None:
        rows = rows.filter(pk__lt=before)

    def item(row):
        material = row.receipt.movement.material
        return {
            "id": row.pk, "material": {"id": material.pk, "name": material.name, "unit": material.unit},
            "receipt": row.receipt.movement_id, "lot_code": row.receipt.lot_code,
            "observed_at": row.observed_at,
            "difference": str(row.observed_quantity - row.snapshot_quantity),
            "movement_changed": row.current_movement_id != row.snapshot_movement_id,
        }

    return stock.page(rows, item)


def lots(business, branch, material_id, after):
    rows = branch_lots(business, branch).filter(movement__material_id=material_id, pk__gt=after).order_by("pk")
    return stock.page(rows, lambda row: {
        "id": row.pk, "receipt": row.movement_id, "lot_code": row.lot_code, "quantity": str(row.remaining),
    })


def draft_for(business, branch, material_id, draft_id):
    return get_object_or_404(_drafts(business, branch, material_id), pk=draft_id)


def detail(business, branch, draft, before):
    current = _snapshot_lots(business, branch).filter(pk=draft.receipt_id).values(
        "remaining", "current_movement", "untracked_removal",
    ).get()
    physical = draft.observations.select_related("created_by").order_by("-revision")
    revision = physical.values_list("revision", flat=True).first() or 0
    physical = physical.filter(revision__lte=revision)
    if before is not None:
        physical = physical.filter(pk__lt=before)
    records = stock.page(physical, lambda row: {
        "revision": row.revision, "quantity": str(row.quantity), "difference": str(row.quantity - draft.snapshot_quantity),
        "note": row.note, "created_by": _actor_name(row.created_by), "created_at": row.created_at,
    })
    quantity = current["remaining"]
    balance_known = quantity >= stock.ZERO and not current["untracked_removal"]
    return _summary(draft) | {
        "observations": records["items"], "next": records["next"], "revision": revision,
        "current_movement": current["current_movement"], "current_quantity": str(quantity) if balance_known else None,
        "movement_changed": current["current_movement"] != draft.snapshot_movement_id,
        "lot_changed": quantity != draft.snapshot_quantity if balance_known else None,
    }


@transaction.atomic
def create_draft(*, actor, business, branch, material_id, lot_id):
    stock.assert_catalog(actor, business, Actions.UPDATE)
    assert_branch_access(actor, business, branch, active=True)
    stock.assert_internal_authority(business)
    material = get_object_or_404(StockMaterial.objects.select_for_update(), pk=material_id, business=business)
    selection = _snapshot_lots(business, branch).filter(movement__material=material).select_related("movement")
    lot = get_object_or_404(selection, pk=lot_id)
    if lot.remaining < stock.ZERO or lot.untracked_removal:
        raise InvalidTransition("This lot balance requires review before counting.")
    draft = StockCountDraft.objects.create(receipt=lot, snapshot_movement_id=lot.current_movement,
                                           snapshot_quantity=lot.remaining, created_by=actor)
    write_actor_audit_log(actor=actor, business=business, instance=draft, action=AuditLog.Actions.CREATE,
        metadata={"kind": "stock_count_snapshot", "receipt": lot.movement_id, "source_movement": lot.current_movement})
    return CRMCommandResult(data=_summary(draft), status_code=201, resource=draft)


@transaction.atomic
def observe(*, actor, business, branch, draft, expected_revision, quantity, note):
    stock.assert_catalog(actor, business, Actions.UPDATE)
    assert_branch_access(actor, business, branch, active=True)
    stock.assert_internal_authority(business)
    stock.quantity_valid(draft.receipt.movement.material, quantity)
    locked = StockCountDraft.objects.select_for_update().get(pk=draft.pk)
    revision = locked.observations.order_by("-revision").values_list("revision", flat=True).first() or 0
    if revision != expected_revision:
        raise InvalidTransition("Refresh the count before recording the next observation.")
    observation = StockCountObservation.objects.create(
        draft=locked, revision=revision + 1, quantity=quantity, note=note, created_by=actor,
    )
    write_actor_audit_log(actor=actor, business=business, instance=observation, action=AuditLog.Actions.CREATE,
        metadata={"kind": "stock_count_observation", "draft": draft.pk, "revision": observation.revision})
    return CRMCommandResult(data={"id": draft.pk, "revision": observation.revision}, status_code=201, resource=observation)
