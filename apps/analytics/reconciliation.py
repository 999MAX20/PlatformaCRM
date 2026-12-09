"""Present the internal ledger comparison without creating reconciliation decisions."""
import csv
from decimal import Decimal
import io

from django.conf import settings
from django.http import HttpResponse
from rest_framework.exceptions import APIException

from apps.core.csv_safety import safe_csv_cell
from apps.core.idempotency import canonical_request_hash
from apps.payments.history_reconciliation import reconcile_dental_history
from apps.payments.models import Payment


ISSUE_LIMIT = 50
CHARGE_SCAN_LIMIT = 2000
ISSUE_TYPES = ("missing", "conflict", "source_conflict")
ISSUE_FIELDS = (
    "section", "issue", "source_id", "fact_id", "branch", "occurred_at", "expected", "recorded", "difference",
)


class ReconciliationChanged(APIException):
    status_code = 409
    default_detail = "Refresh reconciliation before downloading."


def _issue(section, row, names):
    expected = row.get("source_amount")
    recorded = row.get("fact_amount")
    difference = recorded - expected if expected is not None and recorded is not None else None
    return {
        "section": section, "issue": row["issue"], "source_id": row.get("id"), "fact_id": row.get("fact_id"),
        "branch": names.get(row["branch"]), "occurred_at": row["source_at"].isoformat(),
        **{key: format(value, ".2f") if value is not None else None
           for key, value in (("expected", expected), ("recorded", recorded), ("difference", difference))},
    }


def _add_payment_references(business, rows):
    names = {"receipts": Payment.Kinds.RECEIPT, "refunds": Payment.Kinds.REFUND}
    payment_rows = [row for row in rows if row["section"] in names and row["source_id"] is not None]
    if not payment_rows:
        return
    payments = Payment.objects.filter(
        business=business, client__business=business, currency="KZT", source="manual",
        pk__in={row["source_id"] for row in payment_rows},
    ).values("id", "kind", "client_id", "original_id", "original__business_id", "original__client_id", "original__kind")
    by_id = {payment["id"]: payment for payment in payments}
    for row in payment_rows:
        payment = by_id.get(row["source_id"])
        if payment is None or payment["kind"] != names[row["section"]]:
            continue
        original = None
        if (payment["kind"] == Payment.Kinds.REFUND and payment["original__business_id"] == business.pk and
                payment["original__client_id"] == payment["client_id"] and payment["original__kind"] == Payment.Kinds.RECEIPT):
            original = payment["original_id"]
        row["payment_reference"] = {"client": payment["client_id"], "payment": payment["id"], "original": original}


def build_reconciliation(business, *, start, end_exclusive, branches, branch_id, source=None):
    export_limit = settings.EXPORT_SYNC_MAX_ROWS
    current = reconcile_dental_history(business, start_date=start, end_date=end_exclusive,
                                      branch_id=branch_id, detailed=True, issue_limit=export_limit,
                                      charge_limit=CHARGE_SCAN_LIMIT, source=source)
    names = {branch["id"]: branch["name"] for branch in branches}
    charges = current["recorded_charge_checks"]
    sources = current["issue_sample"]
    sections = [
        {"key": key, "checked_count": current[key]["source_count"], **{
            column: current[key][column] for column in ("matched_count", "conflicting_count", "missing_count")
        }} for key in sources
    ]
    sections += [
        {"key": kind, "checked_count": row["recorded_count"], "matched_count": row["matched_count"],
         "conflicting_count": row["conflicting_count"], "missing_count": None}
        for kind, row in charges["totals"].items()
    ]
    issue_count = sum(row["conflicting_count"] + (row["missing_count"] or 0) for row in sections)
    visible_limit = export_limit if issue_count <= export_limit else min(ISSUE_LIMIT, export_limit)
    rows = [_issue(key, issue, names) for key, sample in sources.items() for issue in sample[:visible_limit]]
    rows += [_issue(issue["kind"], issue, names) for issue in charges["issue_sample"][:visible_limit]]
    rows = rows[:visible_limit]
    _add_payment_references(business, rows)
    result = {
        "currency": current["currency"], "timezone": current["timezone"],
        "branches": branches, "sections": sections, "rows": rows,
        "other_currency_count": sum(current[key] for key in (
            "other_currency_payments", "other_currency_calculations", "other_currency_allocations",
        )),
        "issue_count": issue_count,
    }
    if source is not None:
        result["source"] = source
    return result | {"revision": canonical_request_hash([
        business.pk, start.isoformat(), end_exclusive.isoformat(), branch_id, result,
    ])}


def reconciliation_csv(report, *, revision, start, end, branch_id, issue_type):
    if revision != report["revision"] or report["issue_count"] != len(report["rows"]):
        raise ReconciliationChanged()
    rows = [row for row in report["rows"] if issue_type is None or row["issue"] == issue_type]
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(["period_start", "period_end", "branch_filter", "currency", *ISSUE_FIELDS])
    for row in rows:
        writer.writerow([start, end, branch_id, report["currency"], *(
            Decimal(row[key]) if key in ("expected", "recorded", "difference") and row[key] is not None
            else safe_csv_cell(row[key]) for key in ISSUE_FIELDS
        )])
    response = HttpResponse(buffer.getvalue(), content_type="text/csv; charset=utf-8")
    response["Content-Disposition"] = 'attachment; filename="crm-financial-reconciliation.csv"'
    return response, len(rows)
