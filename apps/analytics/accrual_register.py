"""Read-only detail of the accrued amounts shown by manual finance."""
import csv
from decimal import Decimal
from hashlib import sha256
import io
import json

from django.http import HttpResponse
from rest_framework.exceptions import APIException

from apps.analytics.manual_finance import ACCRUAL_REDUCTIONS, posted_accruals
from apps.core.csv_safety import safe_csv_cell


MAX_REGISTER_ROWS = 2000
REGISTER_FIELDS = (
    "id", "kind", "effective_date", "service_ended_at", "occurred_at", "business_timezone",
    "branch", "visit_id", "reverses_fact_id", "amount", "currency",
)


class AccrualRegisterChanged(APIException):
    status_code = 409
    default_detail = "The charge register has changed. Refresh the detail before exporting."


def build_accrual_register(business, start_date, end_date):
    facts = list(posted_accruals(business, start_date, end_date).select_related(
        "branch", "calculation", "booking_basis", "encounter_version__encounter",
        "reverses_charge__encounter_version__encounter",
        "visit_price_correction__calculation__financialevent",
    ).order_by("-effective_date", "-occurred_at", "-pk")[:MAX_REGISTER_ROWS + 1])
    if len(facts) > MAX_REGISTER_ROWS:
        return {"state": "too_many", "limit": MAX_REGISTER_ROWS}
    rows = [_register_row(fact) for fact in facts]
    fingerprint = sha256(json.dumps(
        (business.pk, start_date.isoformat(), end_date.isoformat(), rows),
        ensure_ascii=False, separators=(",", ":"),
    ).encode()).hexdigest()
    return {
        "state": "partial" if rows else "unknown",
        "total": format(sum((Decimal(row["amount"]) for row in rows), Decimal("0.00")), ".2f") if rows else None,
        "revision": fingerprint,
        "rows": rows,
    }


def _register_row(event):
    version = event.reverses_charge.encounter_version if event.reverses_charge_id else event.encounter_version
    source = version.encounter if version else event.calculation or event.booking_basis
    reverses_fact_id = event.reverses_charge_id
    if event.visit_price_correction_id:
        source = event.visit_price_correction.calculation
        original = getattr(source, "financialevent", None)
        reverses_fact_id = original.pk if original else None
    amount = -event.amount if event.kind in ACCRUAL_REDUCTIONS else event.amount
    return {
        "id": event.pk, "kind": event.kind, "effective_date": event.effective_date.isoformat(),
        "service_ended_at": event.service_ended_at.isoformat(), "occurred_at": event.occurred_at.isoformat(),
        "business_timezone": event.business_timezone, "branch": event.branch.name if event.branch else None,
        "visit_id": source.appointment_id if source else None, "reverses_fact_id": reverses_fact_id,
        "amount": format(amount, ".2f"), "currency": event.currency,
    }


def accrual_register_csv(register, *, revision, start_date, end_date):
    if register["state"] != "partial" or revision != register["revision"]:
        raise AccrualRegisterChanged()
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(["period_start", "period_end", "coverage", *REGISTER_FIELDS])
    for row in register["rows"]:
        writer.writerow([start_date, end_date, register["state"], *(
            Decimal(row[field]) if field == "amount" else safe_csv_cell(row[field]) for field in REGISTER_FIELDS
        )])
    response = HttpResponse(buffer.getvalue(), content_type="text/csv; charset=utf-8")
    response["Content-Disposition"] = 'attachment; filename="workspace-accruals.csv"'
    return response
