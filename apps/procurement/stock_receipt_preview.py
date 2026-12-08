"""Validate normalized receipt lines and remember only their document fingerprints."""
import csv
import re
from collections import defaultdict
from datetime import date
from decimal import Decimal
from hashlib import sha256
from io import StringIO

from django.db import connection, transaction
from django.db.models import Q
from django.db.models.functions import Lower, Trim
from rest_framework.exceptions import ValidationError

from apps.branches.access import assert_branch_access
from apps.branches.models import Branch
from apps.businesses.access import Actions
from apps.core.audit import write_actor_audit_log
from apps.core.idempotency import canonical_request_hash
from apps.core.models import AuditLog

from . import stock
from .stock_models import StockMaterial
from .stock_receipt_preview_models import StockReceiptPreviewVersion


FIELDS = ("row_id", "sku", "unit", "quantity", "lot", "expires_on", "unit_cost")
MAX_BYTES = 512 * 1024
MAX_ROWS = 2000
ROW_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:/-]{0,79}")
QUANTITY = re.compile(r"[0-9]{1,9}(?:\.[0-9]{1,3})?")
UNIT_COST = re.compile(r"[0-9]{1,10}(?:\.[0-9]{1,4})?")
ISO_DAY = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")


def available():
    return StockReceiptPreviewVersion._meta.db_table in connection.introspection.table_names()


def document_key(supplier, number, issued_on, currency):
    return canonical_request_hash([supplier.casefold(), number.casefold(), issued_on.isoformat(), currency])


def _read_csv(text):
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
        return rows, sha256(content).hexdigest()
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
    ).values("id", "name", "sku", "unit")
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


def _classify(number, columns, matches, repeated, *, today, cost_allowed):
    result = {"row": number, "row_id": None, "sku": None, "unit": None, "quantity": None,
              "lot": None, "expires_on": None, "unit_cost": None, "material": None}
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
        if len(found) == 1:
            result["material"] = {name: found[0][name] for name in ("id", "name", "unit")}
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


def preview_rows(text, *, actor, business, today):
    rows, fingerprint = _read_csv(text)
    matches = _catalog_matches(business, rows)
    duplicates = _duplicates(rows)
    cost_allowed = stock.receipt_details_enabled(business) and stock.receipt_cost_manageable(actor, business)
    results = [_classify(number, columns, matches, duplicates.get(number), today=today, cost_allowed=cost_allowed)
               for number, columns in rows]
    ready = sum(row["state"] == "matched" for row in results)
    return {"fingerprint": fingerprint, "currency": business.currency, "rows": results, "matched": ready,
            "state": "empty" if not rows else "checked" if ready == len(rows) else "review_required"}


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
