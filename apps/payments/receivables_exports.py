"""Export the authorized, versioned receivables register."""
from datetime import date
from io import BytesIO

from django.http import HttpResponse

from .cashflow_exports import xlsx_amount_cell


POINT_AMOUNTS = ("principal", "applied", "reversed", "balance")
POINT_FIELDS = ("id", "client", "client_name", "branch", "source_fact", "source_date", "posting_date",
                *POINT_AMOUNTS, "issue")
RECEIVABLE_FIELDS = (*POINT_FIELDS, "due_date", "days_overdue")
DATE_FIELDS = {"source_date", "posting_date", "due_date"}


def receivables_export(payload, export_format, language):
    if export_format == "pdf":
        from .receivables_pdf import render_pdf

        content = render_pdf(payload, language)
        mime = "application/pdf"
    else:
        content = _xlsx(payload)
        mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    response = HttpResponse(content, content_type=mime)
    response["Content-Disposition"] = f'attachment; filename="finance-receivables.{export_format}"'
    return response


def _xlsx(payload):
    from openpyxl import Workbook
    from openpyxl.cell import WriteOnlyCell

    workbook = Workbook(write_only=True)
    summary = workbook.create_sheet("Summary")
    summary.column_dimensions["A"].width = 26
    summary.column_dimensions["B"].width = 74
    summary.append(("Field", "Value"))
    summary.append(("as_of", date.fromisoformat(payload["as_of"])))
    for field in ("currency", "coverage", "revision", "unknown_count"):
        summary.append((field, payload[field]))
    summary.append(("total", xlsx_amount_cell(summary, payload["total"])))

    rows = workbook.create_sheet("Receivables")
    rows.freeze_panes = "A2"
    rows.column_dimensions["C"].width = 32
    rows.append(RECEIVABLE_FIELDS)
    for row in payload["rows"]:
        cells = []
        for field in RECEIVABLE_FIELDS:
            value = row.get(field)
            if value is None:
                cells.append(None)
            elif field in POINT_AMOUNTS:
                cells.append(xlsx_amount_cell(rows, value))
            elif field in DATE_FIELDS:
                cells.append(date.fromisoformat(value))
            elif field == "days_overdue":
                cells.append(value)
            else:
                cell = WriteOnlyCell(rows, value=str(value))
                cell.data_type = "s"
                cells.append(cell)
        rows.append(cells)
    output = BytesIO()
    workbook.save(output)
    return output.getvalue()
