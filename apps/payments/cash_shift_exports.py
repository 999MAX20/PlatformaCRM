"""Exports of the versioned cash shift history after permission checks."""

import csv
from datetime import datetime
from decimal import Decimal
from io import BytesIO, StringIO
from zoneinfo import ZoneInfo

from django.http import HttpResponse

from apps.core.csv_safety import safe_csv_cell

from .cash_shifts import SHIFT_REPORT_AMOUNTS, SHIFT_REPORT_TOTALS
from .cashflow_exports import xlsx_amount_cell


FIELDS = ("id", "branch", "register", "state", "opened_at", "closed_at", "timezone", "currency", *SHIFT_REPORT_AMOUNTS)
OPENER_FIELDS = ("opened_by_id", "opened_by")


def shift_history_export(business, filters, shifts, snapshot, opener, export_format, language):
    zone = ZoneInfo(business.timezone)
    rows = [
        {**row, "branch": row["register"]["branch_name"], "register": row["register"]["name"],
         "opened_at": row["opened_at"].astimezone(zone).isoformat(),
         "closed_at": row["closed_at"].astimezone(zone).isoformat() if row["closed_at"] is not None else None,
         "timezone": business.timezone}
        for row in shifts
    ]
    fields = FIELDS + (OPENER_FIELDS if opener else ())
    if opener:
        for row in rows:
            row.update(opened_by_id=opener["id"], opened_by=opener["name"])
    if export_format == "xlsx":
        content = _xlsx(business, filters, rows, snapshot, fields)
        mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    elif export_format == "pdf":
        content = _pdf(business, filters, rows, snapshot, opener, language)
        mime = "application/pdf"
    else:
        content = _csv(rows, fields)
        mime = "text/csv; charset=utf-8"
    response = HttpResponse(content, content_type=mime, headers={"Cache-Control": "private, no-store"})
    response["Content-Disposition"] = f'attachment; filename="cash-shifts.{export_format}"'
    return response


def _csv(rows, fields):
    output = StringIO()
    writer = csv.writer(output)
    writer.writerow(fields)
    for row in rows:
        writer.writerow([
            format(Decimal(row[field]), ".2f") if field in SHIFT_REPORT_AMOUNTS and row[field] is not None
            else safe_csv_cell(row[field]) for field in fields
        ])
    return ("\ufeff" + output.getvalue()).encode("utf-8")


def _xlsx(business, filters, rows, snapshot, fields):
    from openpyxl import Workbook
    from openpyxl.cell import WriteOnlyCell

    workbook = Workbook(write_only=True)
    summary = workbook.create_sheet("Summary")
    summary.column_dimensions["A"].width = 25
    summary.column_dimensions["B"].width = 26
    summary.append(("Field", "Value"))
    summary.append(("timezone", business.timezone))
    summary.append(("currency", business.currency))
    for field, value in sorted(filters.items()):
        summary.append((field, str(value)))
    for field in ("count", "uncounted"):
        summary.append((field, snapshot[field]))
    for field in SHIFT_REPORT_TOTALS:
        summary.append((field, xlsx_amount_cell(summary, snapshot["totals"][field])))
    history = workbook.create_sheet("Shifts")
    history.freeze_panes = "A2"
    history.append(fields)
    for row in rows:
        cells = []
        for field in fields:
            if field in SHIFT_REPORT_AMOUNTS:
                cell = xlsx_amount_cell(history, row[field])
            else:
                cell = WriteOnlyCell(history, value=None if row[field] is None else str(row[field]))
                if row[field] is not None:
                    cell.data_type = "s"
            cells.append(cell)
        history.append(cells)
    output = BytesIO()
    workbook.save(output)
    return output.getvalue()


PDF_LABELS = {
    "ru": ("Кассовые смены", "Суммы по сменам", "Без пересчёта", "Смена и касса", "Открыта",
           "Начальный", "Расходы", "Ожидаемый", "Фактический", "Расхождение"),
    "kk": ("Касса ауысымдары", "Ауысымдар бойынша сомалар", "Саналмаған", "Ауысым және касса", "Ашылды",
           "Бастапқы", "Шығыстар", "Күтілетін", "Нақты", "Айырма"),
    "en": ("Cash shifts", "Shift totals", "Not counted", "Shift and register", "Opened",
           "Opening", "Expenses", "Expected", "Counted", "Difference"),
}


def _pdf(business, filters, rows, snapshot, opener, language):
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.units import mm
    from reportlab.platypus import LongTable, Paragraph, SimpleDocTemplate, Spacer, TableStyle

    from .cashflow_pdf import BOLD, REGULAR, _footer, _line, _money, _register_fonts

    _register_fonts()
    title, totals, uncounted, *columns = PDF_LABELS[language]
    output = BytesIO()
    document = SimpleDocTemplate(output, pagesize=landscape(A4), leftMargin=14 * mm, rightMargin=14 * mm,
                                 topMargin=14 * mm, bottomMargin=14 * mm, title=title, author="PlatformaCRM")
    regular = ParagraphStyle("ShiftCell", fontName=REGULAR, fontSize=9, leading=13, splitLongWords=True)
    right = ParagraphStyle("ShiftAmount", parent=regular, alignment=2)
    bold = ParagraphStyle("ShiftHeader", parent=regular, fontName=BOLD)
    heading = ParagraphStyle("ShiftTitle", parent=bold, fontSize=17, leading=22)
    start, end = filters.get("opened_from", "—"), filters.get("opened_to", "—")
    context = f"{start} – {end} · {_line(business.timezone)} · {_line(business.currency)}"
    if opener:
        context += f' · #{opener["id"]} {_line(opener["name"])}'

    def amounts(row):
        return [Paragraph("—" if row[field] is None else _money(row[field]), right) for field in SHIFT_REPORT_TOTALS]

    cells = [[Paragraph(label, bold) for label in columns],
             [Paragraph(f'{totals} · {snapshot["count"]}', bold), "", *amounts(snapshot["totals"])]]
    for row in rows:
        source = f'#{row["id"]} · {_line(row["register"])}<br/>{_line(row["branch"])}'
        opened = datetime.fromisoformat(row["opened_at"]).strftime("%Y-%m-%d %H:%M")
        cells.append([Paragraph(source, regular), Paragraph(opened, regular), *amounts(row)])
    table = LongTable(cells, colWidths=[width * mm for width in (54, 40, 34, 34, 34, 34, 34)], repeatRows=2)
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#E7F2EE")),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("TOPPADDING", (0, 0), (-1, -1), 7),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
    ]))
    document.build([Paragraph(title, heading), Spacer(1, 2 * mm), Paragraph(context, regular),
                    Paragraph(f'{uncounted}: {snapshot["uncounted"]}', regular), Spacer(1, 4 * mm), table],
                   onFirstPage=_footer, onLaterPages=_footer)
    return output.getvalue()
