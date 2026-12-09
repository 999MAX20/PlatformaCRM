import csv
from io import StringIO

from django.conf import settings
from django.http import HttpResponse

from apps.core.csv_safety import safe_csv_cell
from apps.core.idempotency import canonical_request_hash

from .accounts import account_data
from .company_accounts import company_account_data


def account_snapshot(program, selection, *, client_id):
    return _snapshot(program, selection, client_id, account_data)


def company_snapshot(program, selection, *, beneficiary_id):
    return _snapshot(program, selection, beneficiary_id, company_account_data)


def _snapshot(program, selection, recipient_id, serialize):
    limit = settings.EXPORT_SYNC_MAX_ROWS
    accounts = list(selection[:limit + 1])
    if len(accounts) > limit:
        return {"state": "too_many", "limit": limit}, []
    rows = [serialize(account) for account in accounts]
    revision = canonical_request_hash([program.issuer_id, program.pk, recipient_id, rows])
    return {"state": "ready", "revision": revision}, rows


def account_csv(program, rows):
    return _account_csv(program, rows, ("id", "client", "prepared_in_revision", "created_at", "state"), "customer")


def company_csv(program, rows):
    columns = ("id", "beneficiary", "beneficiary_name", "unit", "prepared_in_revision", "created_at", "state")
    safe_rows = [row | {"beneficiary_name": safe_csv_cell(row["beneficiary_name"])} for row in rows]
    return _account_csv(program, safe_rows, columns, "company")


def _account_csv(program, rows, columns, audience):
    output = StringIO()
    writer = csv.writer(output)
    writer.writerow(("program", *columns))
    writer.writerows([program.pk, *(row[column] for column in columns)] for row in rows)
    response = HttpResponse(output.getvalue(), content_type="text/csv; charset=utf-8")
    response["Content-Disposition"] = f'attachment; filename="loyalty-{audience}-accounts.csv"'
    response["Cache-Control"] = "private, no-store"
    return response
