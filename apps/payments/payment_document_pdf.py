"""Printable payment details from CRM, without fiscal identifiers."""

from io import BytesIO

from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import PageBreak, Paragraph, SimpleDocTemplate, Spacer

from .cashflow_pdf import BOLD, REGULAR, LABELS as CASHFLOW_LABELS, _footer, _line, _money, _register_fonts


LABELS = {
    "ru": {
        "title": "Расчётный документ CRM", "business": "Организация", "branch": "Филиал", "client": "Пациент / клиент",
        "date": "Дата операции", "operation": "Операция CRM", "original": "Исходная оплата CRM", "method": "Способ оплаты",
        "amount": "Сумма операции", "fiscal": "Фискальный статус не подтверждён. Документ сформирован по записи CRM.",
    },
    "kk": {
        "title": "CRM есеп айырысу құжаты", "business": "Ұйым", "branch": "Филиал", "client": "Пациент / клиент",
        "date": "Операция күні", "operation": "CRM операциясы", "original": "Бастапқы CRM төлемі", "method": "Төлем тәсілі",
        "amount": "Операция сомасы", "fiscal": "Фискалдық күй расталмаған. Құжат CRM жазбасы бойынша жасалды.",
    },
    "en": {
        "title": "CRM payment statement", "business": "Business", "branch": "Branch", "client": "Patient / client",
        "date": "Transaction date", "operation": "CRM transaction", "original": "Original CRM payment", "method": "Payment method",
        "amount": "Transaction amount", "fiscal": "Fiscal status is unconfirmed. This statement comes from the CRM record.",
    },
}
LAYOUTS = ("standard", "thermal", "duplicate")


def render_payment_document(payment, details, language, layout="standard"):
    _register_fonts()
    labels = LABELS[language]
    terms = CASHFLOW_LABELS[language]
    output = BytesIO()
    thermal = layout == "thermal"
    margin = (4 if thermal else 20) * mm
    body = ParagraphStyle("PaymentDocument", fontName=REGULAR, fontSize=9 if thermal else 11,
                          leading=12 if thermal else 16, spaceAfter=4 if thermal else 7, splitLongWords=True)
    heading = ParagraphStyle("PaymentDocumentHeading", parent=body, fontName=BOLD,
                             fontSize=12 if thermal else 19, leading=16 if thermal else 25)
    rows = {
        **details,
        "operation": f'{terms["kinds"][payment.kind]} #{payment.pk}',
        "method": terms["methods"].get(payment.method, payment.method),
        "amount": f"{_money(payment.amount)} {payment.currency}",
    }
    if payment.original_id:
        rows["original"] = f"#{payment.original_id}"
    def payment_copy():
        return [Paragraph(labels["title"], heading), Paragraph(labels["fiscal"], body), Spacer(1, 5 * mm),
                *(Paragraph(f'{labels[key]}: {_line(value)}', body) for key, value in rows.items() if value)]

    story = payment_copy()
    if thermal:
        width = 80 * mm
        height = sum(item.wrap(width - 2 * margin - 12, A4[1])[1] + item.getSpaceAfter() for item in story)
        page_size = (width, height + 2 * margin + 16)
    else:
        page_size = A4
    if layout == "duplicate":
        story.extend([PageBreak(), *payment_copy()])
    document = SimpleDocTemplate(output, pagesize=page_size, leftMargin=margin, rightMargin=margin,
                                 topMargin=margin, bottomMargin=margin, title=labels["title"], author="PlatformaCRM")
    if thermal:
        document.build(story)
    else:
        document.build(story, onFirstPage=_footer, onLaterPages=_footer)
    return output.getvalue()
