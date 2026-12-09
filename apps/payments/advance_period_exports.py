"""Serialize the authorized advances report from a single versioned selection."""

import csv
from decimal import Decimal
from io import BytesIO, StringIO

from django.http import HttpResponse

from apps.core.csv_safety import safe_csv_cell

from .balance_register import ADVANCE_PERIOD_FIELDS
from .cashflow_exports import xlsx_amount_cell


CONTEXT = ("start", "as_of", "currency", "coverage")
FIELDS = ("id", "client", "client_name", "branch", "source_fact", "source_date", "posting_date",
          *ADVANCE_PERIOD_FIELDS, "issue")


def advance_period_export(payload, export_format, language):
    if export_format == "xlsx":
        content = _xlsx(payload)
        mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    elif export_format == "pdf":
        from .advance_period_pdf import render_pdf

        content = render_pdf(payload, language)
        mime = "application/pdf"
    else:
        content = _csv(payload)
        mime = "text/csv; charset=utf-8"
    response = HttpResponse(content, content_type=mime)
    response["Content-Disposition"] = f'attachment; filename="finance-advances-period.{export_format}"'
    return response


def _csv(payload):
    buffer = StringIO()
    writer = csv.writer(buffer)
    writer.writerow((*CONTEXT, *FIELDS))
    for row in payload["rows"]:
        writer.writerow([*(payload[field] for field in CONTEXT), *(
            Decimal(row[field]) if field in ADVANCE_PERIOD_FIELDS and row[field] is not None else safe_csv_cell(row[field])
            for field in FIELDS
        )])
    return buffer.getvalue()


def _xlsx(payload):
    from openpyxl import Workbook
    from openpyxl.cell import WriteOnlyCell

    workbook = Workbook(write_only=True)
    summary = workbook.create_sheet("Summary")
    summary.column_dimensions["A"].width = 24
    summary.column_dimensions["B"].width = 28
    summary.append(("Field", "Value"))
    for field in CONTEXT:
        summary.append((field, payload[field]))
    summary.append(("unknown_count", payload["unknown_count"]))
    for field, total in payload["period_totals"].items():
        summary.append((field, xlsx_amount_cell(summary, total)))
    advances = workbook.create_sheet("Advances")
    advances.freeze_panes = "A2"
    advances.append(FIELDS)
    for row in payload["rows"]:
        cells = []
        for field in FIELDS:
            value = row[field]
            if field in ADVANCE_PERIOD_FIELDS:
                cell = xlsx_amount_cell(advances, value)
            else:
                cell = WriteOnlyCell(advances, value=None if value is None else str(value))
                if value is not None:
                    cell.data_type = "s"
            cells.append(cell)
        advances.append(cells)
    output = BytesIO()
    workbook.save(output)
    return output.getvalue()
