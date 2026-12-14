from io import BytesIO

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import LongTable, Paragraph, SimpleDocTemplate, Spacer, TableStyle

from .booking_printables import BALANCE_SIGNS
from .cashflow_pdf import BOLD, REGULAR, _footer, _line, _money, _register_fonts
from .payment_document_pdf import LABELS


COPY = {
    "ru": (
        "Предварительный чек", "Предварительный расчёт. Оплату не подтверждает.",
        "Цена записи", "Подтверждённый расчёт", "Всего", "Осталось к оплате",
        "Акт сверки по пациенту", "Период", "Начальное сальдо", "Конечное сальдо",
        "Доступны только проведённые операции CRM. Полнота остатков не подтверждена.",
        "Дата проводки", "Операция", "Сумма, KZT", "Изменение сальдо", "Проведённые операции CRM, KZT",
    ),
    "kk": (
        "Алдын ала чек", "Алдын ала есеп. Төлемді растамайды.", "Жазылу бағасы",
        "Расталған есеп", "Барлығы", "Төлеу қалдығы", "Пациент бойынша салыстыру актісі", "Кезең",
        "Бастапқы сальдо", "Соңғы сальдо", "CRM-де өткізілген операциялар ғана көрсетілген. Қалдықтардың толықтығы расталмаған.",
        "Өткізу күні", "Операция", "Сома, KZT", "Сальдо өзгерісі", "CRM-де өткізілген операциялар, KZT",
    ),
    "en": (
        "Preliminary receipt", "Preliminary calculation. This does not confirm payment.", "Booked price",
        "Confirmed calculation", "Total", "Amount due", "Patient reconciliation statement", "Period",
        "Opening balance", "Closing balance", "Only posted CRM operations are shown. Balance completeness is unverified.",
        "Posting date", "Operation", "Amount, KZT", "Balance movement", "Posted CRM operations, KZT",
    ),
}
OP_NAMES = {
    "charge": ("Начисление", "Есептеу", "Charge"),
    "booked_charge": ("Начисление по записи", "Жазылу бойынша есептеу", "Booked charge"),
    "plan_charge": ("Начисление по плану", "Жоспар бойынша есептеу", "Plan charge"),
    "plan_charge_reversal": ("Сторно начисления", "Есептеуді кері қайтару", "Charge reversal"),
    "receipt": ("Оплата", "Төлем", "Payment"),
    "refund": ("Возврат", "Қайтару", "Refund"),
    "allocation": ("Зачёт аванса", "Авансты есепке алу", "Advance allocation"),
    "allocation_reversal": ("Отмена зачёта", "Авансты есепке алуды кері қайтару", "Allocation reversal"),
}


def render_preliminary_receipt(data, language):
    _register_fonts()
    title, notice, booking, confirmed, total, due, *_ = COPY[language]
    labels = LABELS[language]
    body = ParagraphStyle("PreliminaryBody", fontName=REGULAR, fontSize=9, leading=12, spaceAfter=4)
    heading = ParagraphStyle("PreliminaryHeader", parent=body, fontName=BOLD, fontSize=12, leading=16)
    story = [Paragraph(title, heading), Paragraph(notice, body), Spacer(1, 3 * mm)]
    story += [Paragraph(f"{labels[key]}: {_line(data[key])}", body) for key in ("business", "branch", "client", "date")]
    story += [Spacer(1, 3 * mm), Paragraph(booking if data["source"] == "booking" else confirmed, body)]
    currency = _line(data["currency"])
    story += [Paragraph(f"{_line(name)} · {_money(amount)} {currency}", body) for name, amount in data["lines"]]
    story.append(Paragraph(f"{total}: {_money(data['total'])} {currency}", heading))
    if data["remaining"] is not None:
        story.append(Paragraph(f"{due}: {_money(data['remaining'])} {currency}", body))
    margin, width = 4 * mm, 80 * mm
    height = sum(item.wrap(width - 2 * margin - 12, A4[1])[1] + item.getSpaceAfter() for item in story)
    output = BytesIO()
    SimpleDocTemplate(output, pagesize=(width, height + 2 * margin + 16), leftMargin=margin, rightMargin=margin,
                      topMargin=margin, bottomMargin=margin, title=title, author="PlatformaCRM").build(story)
    return output.getvalue()


def render_patient_reconciliation(business, client, data, language):
    _register_fonts()
    _, _, _, _, _, _, title, period, start, end, incomplete, *columns, scope = COPY[language]
    body = ParagraphStyle("ReconciliationBody", fontName=REGULAR, fontSize=9, leading=13)
    bold = ParagraphStyle("ReconciliationBold", parent=body, fontName=BOLD)
    heading = ParagraphStyle("ReconciliationHeading", parent=bold, fontSize=18, leading=23)
    labels = LABELS[language]
    story = [Paragraph(title, heading), Spacer(1, 3 * mm), Paragraph(_line(business.name), body),
             Paragraph(f"{labels['client']}: {_line(client.full_name)}", body),
             Paragraph(f"{period}: {data['start']} – {data['end']}", body), Paragraph(scope, body), Spacer(1, 3 * mm)]
    if data["opening"] is None:
        story.append(Paragraph(incomplete, bold))
    else:
        story.extend([Paragraph(f"{start}: {_money(data['opening'])} KZT", bold),
                      Paragraph(f"{end}: {_money(data['closing'])} KZT", bold)])
    col_language = ("ru", "kk", "en").index(language)
    cells = [[Paragraph(label, bold) for label in columns]]
    for fact_id, day, kind, amount in data["facts"]:
        movement = amount * BALANCE_SIGNS[kind]
        cells.append([Paragraph(str(day), body), Paragraph(f"{OP_NAMES[kind][col_language]} #{fact_id}", body),
                      Paragraph(_money(amount), body), Paragraph(f"{movement:+.2f}" if movement else "—", body)])
    if len(cells) > 1:
        table = LongTable(cells, colWidths=[width * mm for width in (28, 66, 32, 42)], repeatRows=1)
        table.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#E7F2EE")),
                                   ("LINEBELOW", (0, 0), (-1, -1), 0.35, colors.lightgrey),
                                   ("VALIGN", (0, 0), (-1, -1), "TOP")]))
        story += [Spacer(1, 4 * mm), table]
    output = BytesIO()
    SimpleDocTemplate(output, pagesize=A4, leftMargin=18*mm, rightMargin=18*mm, topMargin=17*mm, bottomMargin=17*mm,
                      title=title, author="PlatformaCRM").build(story, onFirstPage=_footer, onLaterPages=_footer)
    return output.getvalue()
