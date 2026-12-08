"""Compare a normalized, pre-mapped sample without changing CRM or the source."""
import csv
from collections import Counter
from datetime import date
from decimal import Decimal
import io
import re
from zoneinfo import ZoneInfo

from apps.payments.models import Payment


MAX_BYTES = 512 * 1024
MAX_ROWS = 2000
HEADERS = ("reference", "crm_payment_id", "operation_date", "kind", "amount", "currency")


class PaymentSampleError(ValueError):
    pass


def _sample_row(line, values):
    if (len(values) != len(HEADERS)
            or not re.fullmatch(r"[a-zA-Z0-9_.-]{1,64}", values[0])
            or not re.fullmatch(r"[1-9][0-9]{0,18}", values[1])
            or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", values[2])
            or values[3] not in Payment.Kinds.values
            or not re.fullmatch(r"[0-9]{1,12}(?:\.[0-9]{1,2})?", values[4])
            or not re.fullmatch(r"[A-Z]{3}", values[5])):
        raise PaymentSampleError(f"Invalid payment sample data on line {line}.")
    payment_id, amount = int(values[1]), Decimal(values[4])
    try:
        operation_date = date.fromisoformat(values[2])
    except ValueError:
        raise PaymentSampleError(f"Invalid operation date on line {line}.") from None
    if payment_id > 9223372036854775807 or amount <= 0:
        raise PaymentSampleError(f"Invalid payment sample data on line {line}.")
    return line, values[0], payment_id, operation_date, values[3], amount, values[5]


def read_payment_sample(source):
    data = source.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise PaymentSampleError("The payment sample exceeds 512 KiB.")
    try:
        reader = csv.reader(io.StringIO(data.decode("utf-8-sig"), newline=""), strict=True)
        if tuple(next(reader, ())) != HEADERS:
            raise PaymentSampleError("The payment sample header differs from the supported schema.")
        lines = []
        for values in reader:
            if len(lines) >= MAX_ROWS:
                raise PaymentSampleError("The payment sample exceeds 2000 rows.")
            lines.append(_sample_row(reader.line_num, values))
        return lines
    except (csv.Error, UnicodeError):
        raise PaymentSampleError("The payment sample must be valid UTF-8 CSV.") from None


def _compare_row(row, *, start_date, end_date, timezone, references, payment_ids, payments):
    _, reference, payment_id, operation_date, kind, amount, currency = row
    if references[reference] > 1 or payment_ids[payment_id] > 1:
        return "duplicate"
    if not start_date <= operation_date < end_date:
        return "outside_sample_period"
    if currency != "KZT":
        return "unsupported_currency"
    payment = payments.get(payment_id)
    if payment is None:
        return "payment_unavailable"
    booked, booked_kind, booked_amount, booked_currency = payment
    if booked.astimezone(timezone).date() != operation_date:
        return "operation_date_mismatch"
    if booked_currency != currency:
        return "currency_mismatch"
    if booked_kind != kind:
        return "kind_mismatch"
    if booked_amount != amount:
        return "amount_mismatch"
    return "matched"


def compare_payment_sample(business, sample, *, start_date, end_date, issue_limit):
    zone = ZoneInfo(business.timezone)
    references = Counter(row[1] for row in sample)
    payment_ids = Counter(row[2] for row in sample)
    payments = {pk: fields for pk, *fields in Payment.objects.filter(
        business=business, source="manual", pk__in=payment_ids,
    ).values_list("pk", "occurred_at", "kind", "amount", "currency")}
    counts, issues = Counter(), []
    matched_amounts = {kind: Decimal("0.00") for kind in Payment.Kinds.values}
    for row in sample:
        state = _compare_row(row, start_date=start_date, end_date=end_date, timezone=zone,
                             references=references, payment_ids=payment_ids, payments=payments)
        counts[state] += 1
        if state == "matched":
            matched_amounts[row[4]] += row[5]
        elif len(issues) < issue_limit:
            issues.append({"line": row[0], "issue": state})
    return {
        "coverage": "explicitly_mapped_manual_payment_sample",
        "row_count": len(sample),
        "matched_count": counts["matched"],
        "matched_receipts_kzt": format(matched_amounts[Payment.Kinds.RECEIPT], ".2f"),
        "matched_refunds_kzt": format(matched_amounts[Payment.Kinds.REFUND], ".2f"),
        "issue_counts": {key: value for key, value in counts.items() if key != "matched"},
        "issue_sample": issues,
    }
