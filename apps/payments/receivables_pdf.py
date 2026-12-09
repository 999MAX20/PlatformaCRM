"""Print the scoped receivables snapshot without exposing additional data."""
from io import BytesIO

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import LongTable, Paragraph, SimpleDocTemplate, Spacer, TableStyle

from .cashflow_pdf import BOLD, REGULAR, _footer, _line, _money, _register_fonts
from .receivables_exports import POINT_AMOUNTS


LABELS = {
    "ru": {
        "title": "Дебиторка", "as_of": "На дату", "confirmed": "Подтверждённый долг",
        "review": "Требуют проверки", "snapshot": "Версия отчёта", "source_id": "Факт",
        "columns": ("Пациент и приём", "Филиал", "Срок оплаты", "Просрочка, дн.", "Начислено", "Погашено", "Сторно", "Долг"),
    },
    "kk": {
        "title": "Дебиторлық берешек", "as_of": "Есеп күні", "confirmed": "Расталған берешек",
        "review": "Тексеруді қажет етеді", "snapshot": "Есеп нұсқасы", "source_id": "Факт",
        "columns": ("Пациент және қабылдау", "Филиал", "Төлем мерзімі", "Кешіккен күн", "Есептелді", "Өтелді", "Кері қайтару", "Берешек"),
    },
    "en": {
        "title": "Receivables", "as_of": "As of", "confirmed": "Confirmed balance",
        "review": "Require review", "snapshot": "Report revision", "source_id": "Fact",
        "columns": ("Patient and visit", "Branch", "Due date", "Days overdue", "Charged", "Settled", "Reversed", "Outstanding"),
    },
}


def render_pdf(payload, language):
    _register_fonts()
    labels = LABELS[language]
    output = BytesIO()
    document = SimpleDocTemplate(output, pagesize=landscape(A4), leftMargin=14 * mm, rightMargin=14 * mm,
                                 topMargin=14 * mm, bottomMargin=14 * mm, title=labels["title"], author="PlatformaCRM")
    normal = ParagraphStyle("ReceivableCell", fontName=REGULAR, fontSize=9, leading=13, splitLongWords=True)
    numeric = ParagraphStyle("ReceivableNumber", parent=normal, alignment=2)
    bold = ParagraphStyle("ReceivableHeader", parent=normal, fontName=BOLD)
    title = ParagraphStyle("ReceivableTitle", parent=bold, fontSize=17, leading=22)
    meta = ParagraphStyle("ReceivableMeta", parent=normal, fontSize=8)
    branch_names = {branch["id"]: branch["name"] for branch in payload["branches"]}
    rows = [[Paragraph(label, bold) for label in labels["columns"]]]
    for row in payload["rows"]:
        patient = f'#{row["id"]} · {_line(row["client_name"])}'
        source = f'{labels["source_id"]} #{row["source_fact"]} · {_line(row["posting_date"])}'
        if row["source_date"] != row["posting_date"]:
            source += f' ({_line(row["source_date"])})'
        if row["issue"]:
            source += f'<br/>{labels["review"]}'
        delay = row.get("days_overdue")
        rows.append([
            Paragraph(f"{patient}<br/>{source}", normal),
            Paragraph(_line(branch_names.get(row["branch"], "-")), normal),
            Paragraph(_line(row.get("due_date") or "-"), normal),
            Paragraph("-" if delay is None else str(delay), numeric),
            *(Paragraph("-" if row[field] is None else _money(row[field]), numeric) for field in POINT_AMOUNTS),
        ])
    table = LongTable(rows, colWidths=[width * mm for width in (65, 30, 28, 25, 27, 27, 27, 30)], repeatRows=1)
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#E7F2EE")),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("TOPPADDING", (0, 0), (-1, -1), 7),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
    ]))
    total = "-" if payload["total"] is None else _money(payload["total"])
    document.build([
        Paragraph(labels["title"], title), Spacer(1, 2 * mm),
        Paragraph(f'{labels["as_of"]}: {_line(payload["as_of"])} · {_line(payload["currency"])}', normal),
        Paragraph(f'{labels["confirmed"]}: {total} · {labels["review"]}: {payload["unknown_count"]}', normal),
        Paragraph(f'{labels["snapshot"]}: {_line(payload["revision"])}', meta),
        Spacer(1, 4 * mm), table,
    ], onFirstPage=_footer, onLaterPages=_footer)
    return output.getvalue()
