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
ACCOUNTING_FIELDS = ("id", "kind", "amount", "posting_date", "source_date", "branch_id", "register_id", "shift_id",
                     "payment_id", "original_payment_id", "expense_id")
ACCOUNTING_CONTEXT = ("business", "currency", "timezone", "revision")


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


def cash_accounting_export(report, export_format, language):
    if export_format == "pdf":
        content, mime = _accounting_pdf(report, language), "application/pdf"
    elif export_format == "xlsx":
        content, mime = _accounting_xlsx(report), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    else:
        output = StringIO()
        writer = csv.writer(output)
        writer.writerow((*ACCOUNTING_CONTEXT, *ACCOUNTING_FIELDS))
        context = [safe_csv_cell(report[key]) for key in ACCOUNTING_CONTEXT]
        for row in report["rows"]:
            writer.writerow([*context, *(safe_csv_cell(row[key]) for key in ACCOUNTING_FIELDS)])
        content, mime = "\ufeff" + output.getvalue(), "text/csv; charset=utf-8"
    return HttpResponse(content, content_type=mime, headers={
        "Cache-Control": "private, no-store", "Content-Disposition": f'attachment; filename="cash-accounting.{export_format}"',
    })


def _accounting_xlsx(report):
    from openpyxl import Workbook

    workbook = Workbook(write_only=True)
    summary = workbook.create_sheet("Summary")
    summary.append(("Field", "Value"))
    for key in (*ACCOUNTING_CONTEXT, "count"):
        summary.append((key, report[key]))
    for key, value in report["filters"].items():
        summary.append((key, str(value)))
    for key, amount in report["totals"].items():
        summary.append((key, xlsx_amount_cell(summary, amount)))
    movements = workbook.create_sheet("Movements")
    movements.freeze_panes = "A2"
    movements.append(ACCOUNTING_FIELDS)
    for row in report["rows"]:
        values = {key: str(value) if isinstance(value, int) else value for key, value in row.items()}
        values["amount"] = xlsx_amount_cell(movements, row["amount"])
        movements.append([values[key] for key in ACCOUNTING_FIELDS])
    output = BytesIO()
    workbook.save(output)
    return output.getvalue()


ACCOUNTING_PDF_LABELS = {
    "ru": ("Кассовые операции", "Факт и источник", "Дата проведения", "Филиал / касса / смена", "Сумма"),
    "kk": ("Касса операциялары", "Факт және дереккөз", "Өткізілген күні", "Филиал / касса / ауысым", "Сома"),
    "en": ("Cash movements", "Fact and source", "Posting date", "Branch / register / shift", "Amount"),
}


def _accounting_pdf(report, language):
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.platypus import LongTable, Paragraph, SimpleDocTemplate, Spacer, TableStyle

    from .cashflow_pdf import BOLD, LABELS, REGULAR, _footer, _line, _money, _register_fonts

    _register_fonts()
    title, *columns = ACCOUNTING_PDF_LABELS[language]
    labels = LABELS[language]
    output = BytesIO()
    document = SimpleDocTemplate(output, pagesize=landscape(A4), title=title, author="PlatformaCRM")
    regular = ParagraphStyle("CashAccountingCell", fontName=REGULAR, fontSize=9, leading=13, splitLongWords=True)
    bold = ParagraphStyle("CashAccountingHeader", parent=regular, fontName=BOLD)
    heading = ParagraphStyle("CashAccountingTitle", parent=bold, fontSize=17, leading=22)
    summary_labels = (*labels["summary"][:2], labels["kinds"]["expense"], labels["summary"][2])
    totals = " · ".join(f'{label} {_money(amount)}' for label, amount in
                        zip(summary_labels, report["totals"].values(), strict=True))
    shifts = {shift["id"]: shift["register"] for shift in report["shifts"]}
    cells = [[Paragraph(label, bold) for label in columns]]
    for row in report["rows"]:
        register = shifts[row["shift_id"]]
        source = f'{labels["kinds"][row["kind"]]} #{row["payment_id"] or row["expense_id"]}'
        source += f'<br/>{labels["fact"]} #{row["id"]}'
        day = row["posting_date"]
        if row["source_date"] != day:
            day += f'<br/>{labels["source_date"]} {row["source_date"]}'
        location = f'{_line(register["branch_name"])} #{row["branch_id"]} / {_line(register["name"])} #{row["register_id"]} / #{row["shift_id"]}'
        cells.append([Paragraph(value, regular) for value in (source, day, location, _money(row["amount"]))])
    table = LongTable(cells, colWidths=(150, 110, 285, 120), repeatRows=1)
    table.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#E7F2EE")),
                               ("VALIGN", (0, 0), (-1, -1), "TOP")]))
    context = _line(f'#{report["business"]} · {report["currency"]} · {report["timezone"]} · {report["revision"]}')
    filters = " · ".join(f'{key} {value}' for key, value in report["filters"].items())
    document.build([Paragraph(title, heading), Paragraph(context, regular), Paragraph(_line(filters), regular),
                    Paragraph(f'{totals} · {labels["summary"][3]} {report["count"]}', bold), Spacer(1, 6), table],
                   onFirstPage=_footer, onLaterPages=_footer)
    return output.getvalue()
