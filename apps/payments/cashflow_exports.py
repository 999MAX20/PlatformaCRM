"""Serialize one verified cashflow selection in its requested file format."""

import csv
import hashlib
from datetime import date
from decimal import Decimal
from io import BytesIO, StringIO

from django.conf import settings
from django.http import HttpResponse
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.branches.access import accessible_branches
from apps.businesses.access import Actions, Resources, can
from apps.businesses.models import RolePermission
from apps.core.csv_safety import safe_csv_cell
from .cashflow_report import CONFIRMED_COVERAGE, EXPENSE, cashflow_row, cashflow_totals, confirmed_cashflow_facts
from .models import Payment


CONTEXT_FIELDS = ("start", "end", "coverage", "currency")
FIELDS = ("id", "payment", "kind", "amount", "branch", "method", "group", "source_date", "posting_date", "client",
          "doctor_id", "doctor_name", "fiscal_status")
REGISTRAR_FIELDS = ("registrar_id", "registrar_name")
EXPENSE_FIELDS = ("expense", "expense_shift")


def can_view_cashflow_registrar(actor, business):
    return can(actor, business, Resources.TEAM, Actions.VIEW).scope == RolePermission.Scopes.BUSINESS


def cashflow_export(payload, *, show_registrar, export_format, group, language):
    fields = FIELDS + (REGISTRAR_FIELDS if show_registrar else ())
    totals = payload["totals"] if group is None else next(row for row in payload["groups"] if row["date"] == group)
    if "expenses" in totals:
        fields += EXPENSE_FIELDS
    if export_format == "xlsx":
        return _xlsx(payload, fields, group, totals)
    if export_format == "pdf":
        from .cashflow_pdf import render_cashflow_pdf

        response = HttpResponse(render_cashflow_pdf(payload, totals=totals, group=group, language=language),
                                content_type="application/pdf")
        response["Content-Disposition"] = 'attachment; filename="finance-cashflow.pdf"'
        return response
    return _csv(payload, fields)


def _csv(payload, fields, *, bom=False):
    buffer = StringIO()
    if bom:
        buffer.write("\ufeff")
    writer = csv.writer(buffer)
    writer.writerow([*CONTEXT_FIELDS, *fields])
    for row in payload["rows"]:
        writer.writerow([*(payload[key] for key in CONTEXT_FIELDS), *(
            Decimal(row[key]) if key == "amount" else safe_csv_cell(row.get(key)) for key in fields
        )])
    response = HttpResponse(buffer.getvalue(), content_type="text/csv; charset=utf-8")
    response["Content-Disposition"] = 'attachment; filename="finance-cashflow.csv"'
    return response


def export_cashflow_job(business, actor, parameters):
    show_registrar = can_view_cashflow_registrar(actor, business)
    if show_registrar != parameters["show_registrar"] or business.timezone != parameters["timezone"]:
        raise PermissionDenied("Cash flow export scope changed. Request a new export.")
    branch = parameters.get("branch")
    if branch not in (None, "unassigned") and not accessible_branches(actor, business).filter(pk=branch).exists():
        raise PermissionDenied("The cash flow export branch is no longer available.")

    start, end = date.fromisoformat(parameters["start"]), date.fromisoformat(parameters["end"])
    limit = settings.EXPORT_MAX_ROWS
    selection, _ = confirmed_cashflow_facts(business, start=start, end=end, branch=branch,
        method=parameters.get("method"), doctor_id=parameters.get("doctor_id"),
        registrar_id=parameters.get("registrar_id"), show_registrar=show_registrar, include_details=True)
    amounts = {Payment.Kinds.RECEIPT: Decimal(0), Payment.Kinds.REFUND: Decimal(0), EXPENSE: Decimal(0)}

    def rows():
        for index, fact in enumerate(selection[:limit + 1].iterator(chunk_size=2000), start=1):
            if index > limit:
                raise ValidationError(f"Cash flow export cannot exceed {limit} rows.")
            amounts[fact[2]] += fact[3]
            _, row = cashflow_row(fact, group_by=parameters["group_by"], include_details=True,
                                  show_registrar=show_registrar)
            yield row

    payload = {"start": start.isoformat(), "end": end.isoformat(), "coverage": CONFIRMED_COVERAGE,
               "currency": business.currency, "rows": rows()}
    fields = FIELDS + (REGISTRAR_FIELDS if show_registrar else ())
    if selection.filter(kind=EXPENSE).exists():
        fields += EXPENSE_FIELDS
    response = _csv(payload, fields, bom=True)
    return response, {
        **cashflow_totals(amounts[Payment.Kinds.RECEIPT], amounts[Payment.Kinds.REFUND], amounts[EXPENSE]),
        "currency": business.currency,
        "sha256": hashlib.sha256(response.content).hexdigest(),
    }


def xlsx_amount_cell(sheet, value):
    from openpyxl.cell import WriteOnlyCell

    amount = None if value is None else Decimal(value)
    # Excel stores up to 15 significant digits. Preserve larger totals as exact text.
    if amount is not None and len(amount.normalize().as_tuple().digits) > 15:
        return WriteOnlyCell(sheet, value=format(amount, "f"))
    cell = WriteOnlyCell(sheet, value=amount)
    cell.number_format = "#,##0.00"
    return cell


def _xlsx(payload, fields, group, totals):
    from openpyxl import Workbook
    from openpyxl.cell import WriteOnlyCell

    workbook = Workbook(write_only=True)
    summary = workbook.create_sheet("Summary")
    summary.column_dimensions["A"].width = 22
    summary.column_dimensions["B"].width = 27
    summary.append(("Field", "Value"))
    for key in CONTEXT_FIELDS:
        summary.append((key, payload[key]))
    if group is not None:
        summary.append(("group", group))
    summary.append(("movements", len(payload["rows"])))
    for key in ("opening", "receipts", "refunds", "net", "closing"):
        summary.append((key, xlsx_amount_cell(summary, totals[key])))
    if "expenses" in totals:
        summary.append(("expenses", xlsx_amount_cell(summary, totals["expenses"])))

    movements = workbook.create_sheet("Movements")
    movements.freeze_panes = "A2"
    movements.append(fields)
    for row in payload["rows"]:
        cells = []
        for field in fields:
            value = row.get(field)
            if field == "amount":
                cell = xlsx_amount_cell(movements, value)
            else:
                cell = WriteOnlyCell(movements, value=None if value is None else str(value))
                if value is not None:
                    cell.data_type = "s"
            cells.append(cell)
        movements.append(cells)
    output = BytesIO()
    workbook.save(output)
    response = HttpResponse(output.getvalue(), content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    response["Content-Disposition"] = 'attachment; filename="finance-cashflow.xlsx"'
    return response
