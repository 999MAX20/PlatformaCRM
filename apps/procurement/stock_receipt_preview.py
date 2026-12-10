"""Validate normalized receipt lines and remember only their document fingerprints."""
import csv
import re
from collections import defaultdict
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from hashlib import sha256
from io import StringIO

from django.db import connection, transaction
from django.db.models import Max, Q, Subquery
from django.db.models.functions import Lower, Trim
from django.shortcuts import get_object_or_404
from rest_framework.exceptions import ValidationError

from apps.branches.access import assert_branch_access
from apps.branches.models import Branch
from apps.businesses.access import Actions
from apps.core.audit import write_actor_audit_log
from apps.core.domain_errors import InvalidTransition
from apps.core.idempotency import CRMCommandResult, canonical_request_hash
from apps.core.models import AuditLog

from . import stock
from .stock_models import StockMaterial, StockMovement
from .stock_receipt_preview_models import StockReceiptPostingLine, StockReceiptPreviewMatch, StockReceiptPreviewVersion


FIELDS = ("row_id", "sku", "unit", "quantity", "lot", "expires_on", "unit_cost")
MAX_BYTES = 512 * 1024
MAX_ROWS = 2000
ROW_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:/-]{0,79}")
QUANTITY = re.compile(r"[0-9]{1,9}(?:\.[0-9]{1,3})?")
UNIT_COST = re.compile(r"[0-9]{1,10}(?:\.[0-9]{1,4})?")
ISO_DAY = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")
CATALOG_FIELDS = ("id", "name", "sku", "unit")


def available():
    return StockReceiptPreviewVersion._meta.db_table in connection.introspection.table_names()


def matching_available():
    return StockReceiptPreviewMatch._meta.db_table in connection.introspection.table_names()


def posting_available():
    return StockReceiptPostingLine._meta.db_table in connection.introspection.table_names()


@dataclass(frozen=True)
class PreviewSource:
    rows: list[tuple[int, tuple[str, ...]]]
    fingerprint: str


def document_key(supplier, number, issued_on, currency):
    return canonical_request_hash([supplier.casefold(), number.casefold(), issued_on.isoformat(), currency])


def read_source(text):
    try:
        content = text.encode("utf-8")
    except UnicodeEncodeError:
        raise ValidationError({"csv": "Use a valid UTF-8 CSV file."}) from None
    if len(content) > MAX_BYTES:
        raise ValidationError({"csv": "The normalized CSV exceeds 512 KiB."})
    try:
        reader = csv.reader(StringIO(text.removeprefix("\ufeff"), newline=""), strict=True)
        if tuple(column.strip() for column in next(reader, ())) != FIELDS:
            raise ValidationError({"csv": "Use the normalized stock receipt header."})
        rows = []
        for columns in reader:
            trimmed = tuple(column.strip() for column in columns)
            if not any(trimmed):
                continue
            if len(rows) == MAX_ROWS:
                raise ValidationError({"csv": "Use at most 2000 nonblank rows per file."})
            rows.append((reader.line_num, trimmed))
        return PreviewSource(rows, sha256(content).hexdigest())
    except csv.Error:
        raise ValidationError({"csv": "Use UTF-8 CSV with comma separators and valid quotations."}) from None


def _catalog_matches(business, rows):
    skus = {columns[1] for _, columns in rows if len(columns) == len(FIELDS)
            and len(columns[1]) <= 80 and columns[1].isprintable()}
    keys = {sku.casefold() for sku in skus}
    if not keys:
        return {}
    candidates = StockMaterial.objects.filter(business=business).annotate(legacy_key=Lower(Trim("sku"))).filter(
        Q(sku_key__in=keys) | Q(legacy_key__in={sku.lower() for sku in skus}) | (Q(sku_key="") & ~Q(sku="")),
    ).values(*CATALOG_FIELDS)
    matches = defaultdict(list)
    for item in candidates:
        key = item["sku"].strip().casefold()
        if key in keys:
            matches[key].append(item)
    return matches


def _duplicates(rows):
    references = defaultdict(list)
    for number, columns in rows:
        if len(columns) == len(FIELDS) and ROW_ID.fullmatch(columns[0]):
            references[columns[0]].append((number, columns))
    notes = {}
    for group in references.values():
        if len(group) < 2:
            continue
        if len({columns for _, columns in group}) > 1:
            notes.update((number, "conflicting_row") for number, _ in group)
        else:
            notes.update((number, "repeated_row") for number, _ in group[1:])
    return notes


def _date(value):
    if value and ISO_DAY.fullmatch(value):
        try:
            return date.fromisoformat(value)
        except ValueError:
            pass
    return None


def _catalog_signature(found, target):
    return canonical_request_hash([sorted(found, key=lambda item: item["id"]), target])


def _selectable(material):
    return bool(material and material["sku"].strip() and material["sku"].isprintable()
                and material["unit"] in StockMaterial.Units.values)


def _manual_matches(business, document):
    if not document:
        return {}, {}
    rows = StockReceiptPreviewMatch.objects.filter(document_id=document["id"], document__business=business)
    last_ids = rows.values("row_number").annotate(last=Max("pk")).values("last")
    saved = {row.row_number: row for row in rows.filter(pk__in=Subquery(last_ids))}
    targets = {item["id"]: item for item in StockMaterial.objects.filter(
        business=business, pk__in={row.material_id for row in saved.values()},
    ).values(*CATALOG_FIELDS)}
    return saved, targets


def _classify(number, columns, matches, repeated, *, today, cost_allowed, saved, targets, editable):
    result = {"row": number, "row_id": None, "sku": None, "unit": None, "quantity": None,
              "lot": None, "expires_on": None, "unit_cost": None, "material": None,
              "manual_match": None, "can_match": False}
    if len(columns) != len(FIELDS):
        return result | {"state": "review_required", "issues": ["column_count"]}

    row_id, sku, unit, quantity, lot, expires_on, unit_cost = columns
    issues = []
    if ROW_ID.fullmatch(row_id):
        result["row_id"] = row_id
    else:
        issues.append("row_id")
    if repeated:
        issues.append(repeated)
    if not sku or len(sku) > 80 or not sku.isprintable():
        issues.append("sku")
    else:
        result["sku"] = sku
        found = matches.get(sku.casefold(), ())
        choice = saved.get(number)
        result["can_match"] = editable and result["row_id"] is not None and not repeated and (choice is not None or len(found) != 1)
        if choice is not None:
            target = targets.get(choice.material_id)
            valid = (editable and choice.source_sku == sku and _selectable(target)
                     and choice.catalog_signature == _catalog_signature(found, target))
            result["manual_match"] = {"revision": choice.revision, "selected_sku": choice.selected_sku,
                                      "state": "applied" if valid else "recheck"}
            if valid:
                result["material"] = target
            else:
                issues.append("mapping_stale")
        elif len(found) == 1:
            result["material"] = found[0]
        else:
            issues.append("ambiguous_sku" if found else "unknown_sku")
    if unit in StockMaterial.Units.values:
        result["unit"] = unit
        if result["material"] and unit != result["material"]["unit"]:
            issues.append("unit_mismatch")
    else:
        issues.append("unit")
    amount = Decimal(quantity) if QUANTITY.fullmatch(quantity) else None
    if amount is None or amount <= stock.ZERO or (unit in stock.WHOLE_UNITS and amount != amount.to_integral_value()):
        issues.append("quantity")
    else:
        result["quantity"] = format(amount, "f")
    if lot:
        if len(lot) <= 80 and lot.isprintable():
            result["lot"] = lot
        else:
            issues.append("lot")
    if expires_on:
        expiry = _date(expires_on)
        if expiry is None:
            issues.append("expiry")
        else:
            result["expires_on"] = expiry.isoformat()
            if expiry < today:
                issues.append("expired_lot")
    if unit_cost:
        if not cost_allowed:
            issues.append("price_access")
        elif UNIT_COST.fullmatch(unit_cost):
            result["unit_cost"] = format(Decimal(unit_cost), "f")
        else:
            issues.append("price")
    return result | {"state": "review_required" if issues else "matched", "issues": issues}


def _reconcile_posted_rows(rows, posted, duplicates):
    receipts = {line["row_id"]: line for line in posted.values(
        "row_id", "movement_id", "document__version", "movement__kind", "movement__material_id",
        "movement__material__unit", "movement__quantity", "movement__previous",
    )}
    for row in rows:
        line = receipts.get(row["row_id"])
        if line is None:
            continue
        received = line["movement__quantity"] - line["movement__previous"]
        unit = line["movement__material__unit"]
        measured = (row["row"] not in duplicates and line["movement__kind"] == StockMovement.Kinds.RECEIPT
                    and received > stock.ZERO and unit in StockMaterial.Units.values)
        comparable = (measured and row["quantity"] is not None and row["unit"] == unit
                      and row["material"] is not None and row["material"]["id"] == line["movement__material_id"])
        row["receipt_reconciliation"] = {
            "received_quantity": format(received, "f") if measured else None,
            "received_unit": unit if measured else None,
            "difference": format(Decimal(row["quantity"]) - received, "f") if comparable else None,
        }
    return {row_id: {"movement": line["movement_id"], "version": line["document__version"]}
            for row_id, line in receipts.items()}


def preview_report(source, *, actor, business, branch, today, key, document, matches=None):
    matches = _catalog_matches(business, source.rows) if matches is None else matches
    duplicates = _duplicates(source.rows)
    cost_allowed = stock.receipt_details_enabled(business) and stock.receipt_cost_manageable(actor, business)
    enabled = matching_available()
    saved, targets = _manual_matches(business, document) if enabled else ({}, {})
    editable = enabled and document is not None and document["version"] == document["latest_version"]
    results = [_classify(number, columns, matches, duplicates.get(number), today=today, cost_allowed=cost_allowed,
                         saved=saved, targets=targets, editable=editable) for number, columns in source.rows]
    ready = sum(row["state"] == "matched" for row in results)
    report = {"fingerprint": source.fingerprint, "currency": business.currency, "rows": results, "matched": ready,
              "state": "empty" if not results else "checked" if ready == len(results) else "review_required"}
    if document is not None and posting_available():
        posted = StockReceiptPostingLine.objects.filter(
            original__business=business, original__branch=branch, original__document_key=key, original__version=1,
            document__business=business, document__branch=branch, document__document_key=key,
            movement__branch=branch, movement__material__business=business,
            row_id__in={item["row_id"] for item in results if item["row_id"] is not None},
        ).order_by("row_id")
        report["posted"] = _reconcile_posted_rows(results, posted, duplicates)
    version = {field: value for field, value in document.items() if field != "state"} if document else None
    if stock.external_authority_enabled(business):
        report["erp_draft"] = True
    report["export_revision"] = canonical_request_hash([business.pk, branch.pk, key, version, report])
    return report | {"document": document}


def _versions(business, branch, key):
    return StockReceiptPreviewVersion.objects.filter(business=business, branch=branch, document_key=key)


def _version_payload(row, latest, state):
    return {"id": row.pk, "version": row.version, "latest_version": latest, "state": state,
            "requires_review": row.version > 1 or latest > row.version}


def for_export(business, branch, key, fingerprint):
    records = _versions(business, branch, key)
    row = records.filter(fingerprint=fingerprint).first()
    if row is None:
        return None
    latest = records.order_by("-version").values_list("version", flat=True).first()
    return _version_payload(row, latest, "exact_repeat")


@transaction.atomic
def remember_preview(*, actor, business, branch, key, fingerprint):
    stock.assert_catalog(actor, business, Actions.UPDATE)
    branch = Branch.objects.select_for_update(no_key=True).get(pk=branch.pk, business=business)
    assert_branch_access(actor, business, branch, active=True)
    records = _versions(business, branch, key)
    latest = records.order_by("-version").values_list("version", flat=True).first() or 0
    existing = records.filter(fingerprint=fingerprint).first()
    if existing is not None:
        return _version_payload(existing, latest, "exact_repeat")
    row = records.create(business=business, branch=branch, document_key=key, fingerprint=fingerprint,
                         version=latest + 1, created_by=actor)
    write_actor_audit_log(actor=actor, business=business, instance=row, action=AuditLog.Actions.CREATE,
        metadata={"kind": "stock_receipt_preview", "branch": branch.pk, "version": row.version,
                  "fingerprint": fingerprint})
    return _version_payload(row, row.version, "new_document" if latest == 0 else "revised_document")


@transaction.atomic
def save_match(*, actor, business, branch, key, source, today, row_number, material_id, review_revision):
    stock.assert_catalog(actor, business, Actions.UPDATE)
    branch = Branch.objects.select_for_update(no_key=True).get(pk=branch.pk, business=business)
    assert_branch_access(actor, business, branch, active=True)
    document = for_export(business, branch, key, source.fingerprint)
    if not document or document["version"] != document["latest_version"]:
        raise InvalidTransition("Select the latest checked version of this receipt document.")
    matches = _catalog_matches(business, source.rows)
    report = preview_report(source, actor=actor, business=business, branch=branch, today=today,
                            key=key, document=document, matches=matches)
    if report["export_revision"] != review_revision:
        raise InvalidTransition("Refresh this receipt preview before saving a match.")
    row = next((item for item in report["rows"] if item["row"] == row_number and item["can_match"]
                and item["row_id"] not in report.get("posted", {})), None)
    if row is None:
        raise ValidationError({"row": "Select a receipt line that requires SKU review."})
    current = StockMaterial.objects.filter(business=business).select_for_update(no_key=True).values(*CATALOG_FIELDS)
    material = get_object_or_404(current, pk=material_id)
    if not _selectable(material):
        raise ValidationError({"material": "Choose a catalog item with a valid SKU and unit."})
    version = StockReceiptPreviewMatch.objects.filter(document_id=document["id"], row_number=row_number)
    last = version.order_by("-revision").values_list("revision", flat=True).first() or 0
    mapping = version.create(document_id=document["id"], row_number=row_number, revision=last + 1,
        source_sku=row["sku"], material_id=material["id"], selected_sku=material["sku"],
        catalog_signature=_catalog_signature(matches.get(row["sku"].casefold(), ()), material), created_by=actor)
    write_actor_audit_log(actor=actor, business=business, instance=mapping, action=AuditLog.Actions.CREATE,
        metadata={"kind": "stock_receipt_manual_match", "document": document["id"], "version": document["version"],
                  "row": row_number, "material": material["id"], "revision": mapping.revision})
    return CRMCommandResult(data={"id": mapping.pk}, status_code=200, resource=mapping)
