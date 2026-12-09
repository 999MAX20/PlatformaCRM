"""Serialize one verified cashflow selection in its requested file format."""

import csv
from decimal import Decimal
from io import BytesIO, StringIO

from django.http import HttpResponse

from apps.core.csv_safety import safe_csv_cell


CONTEXT_FIELDS = ("start", "end", "coverage", "currency")
FIELDS = ("id", "payment", "kind", "amount", "branch", "method", "group", "source_date", "posting_date", "client",
          "doctor_id", "doctor_name", "fiscal_status")
REGISTRAR_FIELDS = ("registrar_id", "registrar_name")


def cashflow_export(payload, *, show_registrar, export_format, group, language):
    fields = FIELDS + (REGISTRAR_FIELDS if show_registrar else ())
    totals = payload["totals"] if group is None else next(row for row in payload["groups"] if row["date"] == group)
    if export_format == "xlsx":
        return _xlsx(payload, fields, group, totals)
    if export_format == "pdf":
        from .cashflow_pdf import render_cashflow_pdf

        response = HttpResponse(render_cashflow_pdf(payload, totals=totals, group=group, language=language),
                                content_type="application/pdf")
        response["Content-Disposition"] = 'attachment; filename="finance-cashflow.pdf"'
        return response
    return _csv(payload, fields)


def _csv(payload, fields):
    buffer = StringIO()
    writer = csv.writer(buffer)
    writer.writerow([*CONTEXT_FIELDS, *fields])
    for row in payload["rows"]:
        writer.writerow([*(payload[key] for key in CONTEXT_FIELDS), *(
            Decimal(row[key]) if key == "amount" else safe_csv_cell(row[key]) for key in fields
        )])
    response = HttpResponse(buffer.getvalue(), content_type="text/csv; charset=utf-8")
    response["Content-Disposition"] = 'attachment; filename="finance-cashflow.csv"'
    return response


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

    movements = workbook.create_sheet("Movements")
    movements.freeze_panes = "A2"
    movements.append(fields)
    for row in payload["rows"]:
        cells = []
        for field in fields:
            value = row[field]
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
