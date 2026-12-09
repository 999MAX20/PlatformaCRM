"""Printable advances report in the application language."""

from io import BytesIO

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import LongTable, Paragraph, SimpleDocTemplate, Spacer, TableStyle

from .balance_register import ADVANCE_PERIOD_FIELDS
from .cashflow_pdf import BOLD, REGULAR, _footer, _line, _money, _register_fonts


LABELS = {
    "ru": ("Авансы за период", "Требуют проверки", "Подтверждённые суммы", "Оплата и пациент", "Филиал",
           "На начало", "Получено", "Зачтено", "Возвращено", "На конец"),
    "kk": ("Кезеңдегі аванстар", "Тексеруді қажет етеді", "Расталған сомалар", "Төлем және пациент", "Филиал",
           "Бастапқы қалдық", "Алынды", "Есепке алынды", "Қайтарылды", "Соңғы қалдық"),
    "en": ("Advances by period", "Require review", "Confirmed amounts", "Payment and patient", "Branch",
           "Opening", "Received", "Allocated", "Refunded", "Closing"),
}


def render_pdf(payload, language):
    _register_fonts()
    heading, review, summary, patient, branch, *amounts = LABELS[language]
    output = BytesIO()
    document = SimpleDocTemplate(output, pagesize=landscape(A4), leftMargin=14 * mm, rightMargin=14 * mm,
                                 topMargin=14 * mm, bottomMargin=14 * mm, title=heading, author="PlatformaCRM")
    regular = ParagraphStyle("AdvanceCell", fontName=REGULAR, fontSize=9, leading=13, splitLongWords=True)
    right = ParagraphStyle("AdvanceAmount", parent=regular, alignment=2)
    bold = ParagraphStyle("AdvanceHeader", parent=regular, fontName=BOLD)
    title = ParagraphStyle("AdvanceTitle", parent=bold, fontSize=17, leading=22)
    meta = f'{payload["start"]} – {payload["as_of"]} · {_line(payload["currency"])}'
    branches = {item["id"]: item["name"] for item in payload["branches"]}
    totals = payload["period_totals"]

    def amount_cell(value):
        return Paragraph("—" if value is None else _money(value), right)

    cells = [[Paragraph(label, bold) for label in (patient, branch, *amounts)]]
    cells.append([Paragraph(summary, bold), "",
                  *(amount_cell(totals[field]) for field in ADVANCE_PERIOD_FIELDS)])
    for row in payload["rows"]:
        source = f'#{row["id"]} · {_line(row["client_name"])}'
        cells.append([Paragraph(source, regular), Paragraph(_line(branches.get(row["branch"], "—")), regular),
                      *(amount_cell(row[field]) for field in ADVANCE_PERIOD_FIELDS)])

    table = LongTable(cells, colWidths=[width * mm for width in (56, 28, 36, 36, 36, 36, 36)], repeatRows=2)
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#E7F2EE")),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("TOPPADDING", (0, 0), (-1, -1), 7),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
    ]))
    document.build([Paragraph(heading, title), Spacer(1, 2 * mm), Paragraph(meta, regular),
                    Paragraph(f'{review}: {payload["unknown_count"]}', regular), Spacer(1, 4 * mm), table],
                   onFirstPage=_footer, onLaterPages=_footer)
    return output.getvalue()
