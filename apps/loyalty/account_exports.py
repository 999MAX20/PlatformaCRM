import csv
from io import StringIO

from django.conf import settings
from django.http import HttpResponse

from apps.core.idempotency import canonical_request_hash

from .accounts import account_data


def account_snapshot(program, selection, *, client_id):
    limit = settings.EXPORT_SYNC_MAX_ROWS
    accounts = list(selection[:limit + 1])
    if len(accounts) > limit:
        return {"state": "too_many", "limit": limit}, []
    rows = [account_data(account) for account in accounts]
    revision = canonical_request_hash([program.issuer_id, program.pk, client_id, rows])
    return {"state": "ready", "revision": revision}, rows


def account_csv(program, rows):
    output = StringIO()
    writer = csv.writer(output)
    columns = ("id", "client", "prepared_in_revision", "created_at", "state")
    writer.writerow(("program", *columns))
    writer.writerows([program.pk, *(row[column] for column in columns)] for row in rows)
    response = HttpResponse(output.getvalue(), content_type="text/csv; charset=utf-8")
    response["Content-Disposition"] = 'attachment; filename="loyalty-customer-accounts.csv"'
    response["Cache-Control"] = "private, no-store"
    return response
