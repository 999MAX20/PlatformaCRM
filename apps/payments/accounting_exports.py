"""Render only the authorized financial columns, from the same revision as the screen."""
import csv
from io import BytesIO, StringIO

from django.http import HttpResponse

from apps.core.csv_safety import safe_csv_cell
from .accounting_reports import FIELDS
from .cashflow_exports import xlsx_amount_cell


AMOUNTS = ("principal", "applied", "reversed", "balance", "amount")
CONTEXT = ("business", "currency", "timezone", "revision", "coverage")


def accounting_export(report, export_format, language):
    kind = report["filters"]["report"]
    fields = FIELDS[kind]
    context = {key: report[key] for key in CONTEXT} | {
        f"filter_{key}": value for key, value in report["filters"].items()
    }
    if export_format == "pdf":
        content, mime = _pdf(report, language), "application/pdf"
    elif export_format == "xlsx":
        content = _xlsx(report, fields, context)
        mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    else:
        output = StringIO()
        writer = csv.writer(output)
        writer.writerow([*context, *fields])
        for row in report["rows"]:
            writer.writerow([*context.values(), *(safe_csv_cell(row[key]) for key in fields)])
        content, mime = "\ufeff" + output.getvalue(), "text/csv; charset=utf-8"
    return HttpResponse(content, content_type=mime, headers={
        "Cache-Control": "private, no-store",
        "Content-Disposition": f'attachment; filename="accounting-{kind}.{export_format}"',
    })


def _xlsx(report, fields, context):
    from openpyxl import Workbook

    workbook = Workbook(write_only=True)
    summary = workbook.create_sheet("Summary")
    summary.column_dimensions["A"].width = 24
    summary.column_dimensions["B"].width = 70
    for key, value in (context | {"count": report["count"]}).items():
        summary.append((key, str(value)))
    for key, amount in report.get("totals", {}).items():
        summary.append((key, xlsx_amount_cell(summary, amount)))
    if "total" in report:
        summary.append(("total", xlsx_amount_cell(summary, report["total"])))
        summary.append(("unknown_count", report["unknown_count"]))
    rows = workbook.create_sheet("Rows")
    rows.freeze_panes = "A2"
    for index, key in enumerate(fields):
        rows.column_dimensions[chr(65 + index)].width = 26 if key in ("kind", "source") else 17
    rows.append(fields)
    for row in report["rows"]:
        rows.append([xlsx_amount_cell(rows, row[key]) if key in AMOUNTS else
                     str(row[key]) if row[key] is not None else None for key in fields])
    output = BytesIO()
    workbook.save(output)
    return output.getvalue()


TEXT = {
    "ru": {
        "cashflow": "Движение денежных средств", "journal": "Журнал операций",
        "receivables": "Долги", "advances": "Авансы", "client": "Пациент", "review": "Требует проверки",
        "debt": ("Начислено", "Погашено", "Сторно", "Долг"),
        "advance": ("Получено", "Зачтено", "Возвращено", "Остаток"),
        "known": "Известный остаток", "all": "Все филиалы", "no_branch": "Без филиала",
        "kinds": ("Начисление визита", "Начисление по записи", "Начисление по плану", "Сторно начисления",
                  "Снижение стоимости", "Зачёт оплаты", "Сторно зачёта"),
    },
    "kk": {
        "cashflow": "Ақша қозғалысы", "journal": "Операциялар журналы",
        "receivables": "Қарыздар", "advances": "Аванстар", "client": "Пациент", "review": "Тексеру қажет",
        "debt": ("Есептелді", "Өтелді", "Кері жазба", "Қарыз"),
        "advance": ("Алынды", "Есепке алынды", "Қайтарылды", "Қалдық"),
        "known": "Белгілі қалдық", "all": "Барлық филиалдар", "no_branch": "Филиалсыз",
        "kinds": ("Қабылдау ақысы", "Жазылу бойынша есептеу", "Жоспар бойынша есептеу", "Есептеуді қайтару",
                  "Бағаны төмендету", "Төлемді есепке алу", "Есепке алуды қайтару"),
    },
    "en": {
        "cashflow": "Cash flow", "journal": "Transaction journal",
        "receivables": "Debts", "advances": "Advances", "client": "Patient", "review": "Review required",
        "debt": ("Charged", "Paid", "Reversed", "Debt"), "advance": ("Received", "Applied", "Refunded", "Balance"),
        "known": "Known balance", "all": "All branches", "no_branch": "No branch",
        "kinds": ("Visit charge", "Booking charge", "Plan charge", "Reversed charge",
                  "Price reduction", "Applied payment", "Reversed allocation"),
    },
}


def _pdf(report, language):
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.platypus import LongTable, Paragraph, SimpleDocTemplate, Spacer, TableStyle

    from .cashflow_pdf import BOLD, LABELS, REGULAR, _footer, _line, _money, _register_fonts

    _register_fonts()
    labels, text = LABELS[language], TEXT[language]
    kinds = labels["kinds"] | dict(zip(("charge", "booked_charge", "plan_charge", "plan_charge_reversal",
        "visit_price_reduction", "allocation", "allocation_reversal"), text["kinds"], strict=True))
    filters = report["filters"]
    kind = filters["report"]
    balance = kind in ("receivables", "advances")
    title = text[kind]
    output = BytesIO()
    document = SimpleDocTemplate(output, pagesize=landscape(A4), title=title, author="PlatformaCRM",
                                 leftMargin=30, rightMargin=30, topMargin=32, bottomMargin=38)
    cell = ParagraphStyle("Accounting", fontName=REGULAR, fontSize=9, leading=13, splitLongWords=True)
    bold = ParagraphStyle("AccountingBold", parent=cell, fontName=BOLD)
    heading = ParagraphStyle("AccountingTitle", parent=bold, fontSize=16, leading=22)
    branches = {row["id"]: f'{_line(row["name"])} #{row["id"]}' for row in report["branches"]}
    scope = [f'#{report["business"]}', report["currency"], report["timezone"],
             " – ".join(filters[k] for k in ("start", "end") if k in filters),
             branches.get(filters.get("branch_id"), text["all"])]
    if "kind" in filters:
        scope.append(kinds[filters["kind"]])
    if "method" in filters:
        scope.append(labels["methods"][filters["method"]])
    if "client" in filters:
        scope.append(f'{text["client"]} #{filters["client"]}')
    summary = [f'{labels["summary"][3]} {report["count"]}']
    date, source, location, method, _, amount, _ = labels["columns"]
    if balance:
        columns = [date, location, text["client"], source, *text["debt" if kind == "receivables" else "advance"]]
        widths = [95, 108, 75, 97, 90, 90, 90, 110]
        summary.extend((f'{text["known"]} {_money(report["total"]) if report["total"] is not None else "—"}',
                        f'{text["review"]} {report["unknown_count"]}'))
    else:
        columns, widths = [date, location, source, amount], [115, 155, 215, 116]
        if kind == "cashflow":
            columns.insert(-1, method)
            widths.insert(-1, 118)
            names = (*labels["summary"][:2], kinds["expense"], labels["summary"][2])
            for name, key in zip(names, ("receipts", "refunds", "expenses", "net"), strict=True):
                summary.append(f'{name} {_money(report["totals"][key])}')
    cells = [[Paragraph(value, bold) for value in columns]]
    for row in report["rows"]:
        day = row["posting_date"]
        if row["source_date"] != day:
            day += f'<br/>{labels["source_date"]} {row["source_date"]}'
        values = [day, branches.get(row["branch"], text["no_branch"])]
        if balance:
            values.extend((f'#{row["client"]}', f'#{row["id"]}<br/>{labels["fact"]} #{row["source_fact"]}'))
            values.extend(_money(row[key]) if row[key] is not None else text["review"] for key in AMOUNTS[:4])
        else:
            ref = row.get("source_id") or row.get("payment") or row.get("expense")
            values.append(f'{kinds[row["kind"]]} #{ref}<br/>{labels["fact"]} #{row["id"]}')
            if kind == "cashflow":
                values.append(labels["methods"][row["method"]])
            values.append(_money(row["amount"]))
        cells.append([Paragraph(value, cell) for value in values])
    table = LongTable(cells, colWidths=widths, repeatRows=1)
    table.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#E7F2EE")),
                               ("VALIGN", (0, 0), (-1, -1), "TOP")]))
    document.build([Paragraph(title, heading), Paragraph(" · ".join(scope), cell),
                    Paragraph(report["revision"], cell), Paragraph(" · ".join(summary), bold),
                    Spacer(1, 8), table], onFirstPage=_footer, onLaterPages=_footer)
    return output.getvalue()
