"""Post selected, revalidated lines from a normalized receipt preview."""
from datetime import date
from decimal import Decimal
from zoneinfo import ZoneInfo

from django.core import signing
from django.db import transaction
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.branches.access import assert_branch_access
from apps.branches.models import Branch
from apps.businesses.access import Actions
from apps.core.audit import write_actor_audit_log
from apps.core.domain_errors import InvalidTransition
from apps.core.idempotency import CRMCommandResult
from apps.core.models import AuditLog

from . import stock, stock_receipt_preview as receipts
from .stock_models import StockMaterial, StockMovement, StockReceiptSupplier
from .stock_receipt_preview_models import StockReceiptPostingLine, StockReceiptPreviewVersion


MAX_SELECTED = 50
TOKEN_SALT = "stock-receipt-confirm"


def _claim(actor, business, branch, report):
    return [actor.pk, business.pk, branch.pk, report["document"]["id"], report["export_revision"]]


def confirmation_token(actor, business, branch, report):
    document = report["document"]
    if (document is None or document["version"] != document["latest_version"] or "posted" not in report
            or report.get("erp_draft")
            or not stock.receipt_details_enabled(business)):
        return None
    if not any(row["state"] == "matched" and row["row_id"] not in report["posted"] for row in report["rows"]):
        return None
    return signing.Signer(salt=TOKEN_SALT).sign_object(_claim(actor, business, branch, report))


def _verify(token, actor, business, branch, report):
    try:
        claims = signing.Signer(salt=TOKEN_SALT).unsign_object(token)
    except signing.BadSignature:
        raise InvalidTransition("Refresh the receipt preview before posting.") from None
    if claims != _claim(actor, business, branch, report):
        raise InvalidTransition("Refresh the receipt preview before posting.")


@transaction.atomic
def post_lines(actor, business, branch, *, key, source, token, selected, supplier_name):
    stock.assert_catalog(actor, business, Actions.UPDATE)
    if not stock.receipt_details_enabled(business):
        raise PermissionDenied("Stock receipt posting is not available for this business.")
    branch = Branch.objects.select_for_update(no_key=True).get(pk=branch.pk, business=business)
    assert_branch_access(actor, business, branch, active=True)
    stock.assert_internal_authority(business)
    document = receipts.for_export(business, branch, key, source.fingerprint)
    if document is None or document["version"] != document["latest_version"]:
        raise InvalidTransition("Select the latest checked version of this receipt document.")
    today = timezone.localdate(timezone=ZoneInfo(business.timezone))
    report = receipts.preview_report(source, actor=actor, business=business, branch=branch,
                                     today=today, key=key, document=document)
    _verify(token, actor, business, branch, report)
    candidates = {row["row"]: row for row in report["rows"] if row["state"] == "matched"
                  and row["row_id"] not in report["posted"]}
    if not set(selected).issubset(candidates):
        raise ValidationError({"lines": "Select only checked lines that have not been received."})
    chosen = [candidates[number] for number in selected]
    materials = {row["material"]["id"] for row in chosen}
    locked = list(StockMaterial.objects.select_for_update().filter(business=business, pk__in=materials).order_by("pk"))
    if len(locked) != len(materials):
        raise InvalidTransition("Refresh the receipt preview before posting.")
    current = receipts.preview_report(source, actor=actor, business=business, branch=branch,
                                      today=today, key=key, document=document)
    _verify(token, actor, business, branch, current)
    first_version = get_object_or_404(StockReceiptPreviewVersion, business=business, branch=branch, document_key=key, version=1)
    stock_receipts = []
    for row in chosen:
        material = row["material"]["id"]
        last = StockMovement.objects.filter(material_id=material, branch=branch).order_by("-pk").first()
        details = {"lot_code": row["lot"], "expires_on": date.fromisoformat(row["expires_on"]) if row["expires_on"] else None,
                   "unit_cost": Decimal(row["unit_cost"]) if row["unit_cost"] is not None else None}
        receipt = stock.post_movements(
            actor=actor, business=business, branch=branch, kind=StockMovement.Kinds.RECEIPT,
            lines=[{"material": material, "quantity": Decimal(row["quantity"]),
                    "revision": last.pk if last else 0, "receipt_details": details}],
        ).resource
        stock_receipts.append(StockReceiptPostingLine.objects.create(
            original=first_version, document_id=document["id"], row_id=row["row_id"], movement=receipt,
        ))
    if stock.receipt_suppliers_available():
        StockReceiptSupplier.objects.bulk_create([
            StockReceiptSupplier(movement_id=line.movement_id, name=supplier_name) for line in stock_receipts
        ])
    write_actor_audit_log(actor=actor, business=business, instance=stock_receipts[0], action=AuditLog.Actions.CREATE,
        metadata={"kind": "stock_receipt_csv_posted", "branch": branch.pk, "document": document["id"],
                  "rows": selected, "movement_ids": [item.movement_id for item in stock_receipts]})
    return CRMCommandResult(data={"movements": [item.movement_id for item in stock_receipts]},
                            status_code=201, resource=stock_receipts[0])
