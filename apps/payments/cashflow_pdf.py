"""Render a printable copy of an already authorized cashflow selection."""

from decimal import Decimal
from functools import lru_cache
from importlib.resources import files
from io import BytesIO
from threading import Lock
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import LongTable, Paragraph, SimpleDocTemplate, Spacer, TableStyle


LABELS = {
    "ru": {
        "title": "Поступления и возвраты", "period": "Период", "group": "Группа",
        "columns": ("Дата", "Источник", "Филиал", "Способ", "Участники", "Сумма", "Статус чека"),
        "summary": ("Поступления", "Возвраты", "Чистое движение", "Операций"),
        "kinds": {"receipt": "Поступление", "refund": "Возврат", "expense": "Расход"},
        "methods": {"cash": "Наличные", "card": "Карта", "transfer": "Перевод", "other": "Другой"},
        "doctor": "Специалист", "registrar": "Зарегистрировал", "fact": "Факт",
        "source_date": "Исходная дата", "unknown": "Неизвестен",
    },
    "kk": {
        "title": "Түсімдер мен қайтарымдар", "period": "Кезең", "group": "Топ",
        "columns": ("Күні", "Дереккөз", "Филиал", "Тәсіл", "Қатысушылар", "Сома", "Чек күйі"),
        "summary": ("Түсімдер", "Қайтарымдар", "Таза қозғалыс", "Операциялар"),
        "kinds": {"receipt": "Түсім", "refund": "Қайтарым", "expense": "Шығыс"},
        "methods": {"cash": "Қолма-қол", "card": "Карта", "transfer": "Аударым", "other": "Басқа"},
        "doctor": "Маман", "registrar": "Тіркеген", "fact": "Факт",
        "source_date": "Бастапқы күн", "unknown": "Белгісіз",
    },
    "en": {
        "title": "Receipts and refunds", "period": "Period", "group": "Group",
        "columns": ("Date", "Source", "Branch", "Method", "People", "Amount", "Fiscal receipt"),
        "summary": ("Receipts", "Refunds", "Net movement", "Movements"),
        "kinds": {"receipt": "Receipt", "refund": "Refund", "expense": "Expense"},
        "methods": {"cash": "Cash", "card": "Card", "transfer": "Transfer", "other": "Other"},
        "doctor": "Specialist", "registrar": "Recorded by", "fact": "Fact",
        "source_date": "Source date", "unknown": "Unknown",
    },
}
REGULAR = "CashflowNotoSans"
BOLD = "CashflowNotoSansBold"
FONT_LOCK = Lock()


@lru_cache(maxsize=1)
def _register_fonts():
    with FONT_LOCK:
        assets = files("apps.medical").joinpath("assets", "fonts")
        for name, filename in ((REGULAR, "NotoSans-Regular.ttf"), (BOLD, "NotoSans-Bold.ttf")):
            if name not in pdfmetrics.getRegisteredFontNames():
                pdfmetrics.registerFont(TTFont(name, str(assets.joinpath(filename))))


def _line(value):
    return escape(" ".join(str(value).split()))


def _money(amount):
    return f"{Decimal(amount):,.2f}".replace(",", " ")


def _footer(canvas, document):
    canvas.setFont(REGULAR, 8)
    canvas.setFillColor(colors.HexColor("#485751"))
    canvas.drawString(14 * mm, 8 * mm, "PlatformaCRM")
    canvas.drawRightString(document.pagesize[0] - 14 * mm, 8 * mm, str(document.page))


def render_cashflow_pdf(payload, *, totals, group, language):
    _register_fonts()
    labels = LABELS[language]
    output = BytesIO()
    page = SimpleDocTemplate(output, pagesize=landscape(A4), leftMargin=14 * mm, rightMargin=14 * mm,
                             topMargin=14 * mm, bottomMargin=14 * mm, title=labels["title"], author="PlatformaCRM")
    regular = ParagraphStyle("CashflowCell", fontName=REGULAR, fontSize=8.5, leading=12, splitLongWords=True)
    right = ParagraphStyle("CashflowAmount", parent=regular, alignment=2)
    bold = ParagraphStyle("CashflowHeader", parent=regular, fontName=BOLD)
    title = ParagraphStyle("CashflowTitle", parent=bold, fontSize=18, leading=22)
    currency = _line(payload["currency"])
    meta = f'{labels["period"]} {_line(payload["start"])} - {_line(payload["end"])} · {currency}'
    if group is not None:
        meta += f' · {labels["group"]} {_line(group)}'
    summary = " · ".join(f"{label} {value}" for label, value in zip(
        labels["summary"], (*(_money(totals[key]) for key in ("receipts", "refunds", "net")), len(payload["rows"])),
        strict=True,
    ))
    if "expenses" in totals:
        summary += f' · {labels["kinds"]["expense"]} {_money(totals["expenses"])}'
    story = [Paragraph(labels["title"], title), Spacer(1, 2 * mm), Paragraph(meta, regular),
             Spacer(1, 3 * mm), Paragraph(summary, bold), Spacer(1, 4 * mm)]

    branches = {branch["id"]: branch["name"] for branch in payload["branches"]}
    cells = [[Paragraph(label, bold) for label in labels["columns"]]]
    for row in payload["rows"]:
        date = _line(row["posting_date"])
        if row["source_date"] != row["posting_date"]:
            date += f'<br/>{labels["source_date"]} {_line(row["source_date"])}'
        operation = f'{labels["kinds"][row["kind"]]} #{row.get("expense") or row["payment"]}<br/>{labels["fact"]} #{row["id"]}'
        if row.get("expense_shift") is not None:
            shift_label = {"ru": "Смена", "kk": "Ауысым", "en": "Shift"}[language]
            operation += f'<br/>{shift_label} #{row["expense_shift"]}'
        people = []
        if row["doctor_id"] is not None:
            doctor = row["doctor_name"] or f'#{row["doctor_id"]}'
            people.append(f'{labels["doctor"]} {_line(doctor)}')
        if row.get("registrar_id") is not None:
            registrar = row["registrar_name"] or f'#{row["registrar_id"]}'
            people.append(f'{labels["registrar"]} {_line(registrar)}')
        amount = row["amount"] if row["kind"] == "receipt" else f'-{row["amount"]}'
        cells.append([
            Paragraph(date, regular),
            Paragraph(operation, regular),
            Paragraph(_line(branches.get(row["branch"], "-")), regular),
            Paragraph(labels["methods"][row["method"]], regular),
            Paragraph("<br/>".join(people) or "-", regular),
            Paragraph(f"{_money(amount)} {currency}", right),
            Paragraph(labels["unknown"] if row["fiscal_status"] == "unknown" else "-", regular),
        ])
    table = LongTable(cells, colWidths=[width * mm for width in (32, 37, 33, 27, 61, 41, 32)], repeatRows=1)
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#E7F2EE")),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#F5F8F7")]),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("TOPPADDING", (0, 0), (-1, -1), 7),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
    ]))
    page.build([*story, table], onFirstPage=_footer, onLaterPages=_footer)
    return output.getvalue()
