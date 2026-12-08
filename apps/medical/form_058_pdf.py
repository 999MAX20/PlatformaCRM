from zoneinfo import ZoneInfo

from django.utils.dateparse import parse_date, parse_datetime
from reportlab.lib import colors
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import CondPageBreak, KeepTogether, LongTable, PageBreak, Paragraph, Spacer, Table, TableStyle

from .document_pdf import BOLD, REGULAR, DraftPrintData, DocumentRenderUnavailable, _literal, render_draft_pdf
from .form_058 import build_form_058_data
from .form_058_child_exam import CONTENT_KEY as CHILD_EXAM_KEY, SECTIONS as CHILD_SECTIONS, TITLE as CHILD_TITLE


PROFILE_LABELS = (
    "Индивидуальный идентификационный номер", "Фамилия, имя, отчество (при наличии)",
    "Дата рождения", "Пол", "Возраст", "Национальность", "Житель", "Адрес проживания",
    "Место работы / учёбы / детского учреждения", "Наименование страховой компании, № страхового полиса",
)
EXAM_FIELDS = (
    ("Диагноз", "diagnosis"), ("Жалобы", "complaints"),
    ("Перенесённые и сопутствующие заболевания", "concomitant_conditions"),
    ("Развитие настоящего заболевания", "anamnesis"),
    ("Данные объективного исследования, внешний осмотр", "examination"),
    ("Прикус", "bite"), ("Состояние слизистой оболочки полости рта, дёсен, альвеолярных отростков и нёба", "oral_tissues"),
    ("Данные рентгеновских, лабораторных исследований", "investigation_results"),
)
TOOTH_LABELS = {
    "caries": "Кариес", "treated": "Вылечен", "filling": "Пломба", "crown": "Коронка",
    "implant": "Имплантат", "absent": "Отсутствует", "observation": "Наблюдение",
}
PERMANENT_TEETH = (
    ("Верхняя", (*range(18, 10, -1), *range(21, 29))),
    ("Нижняя", (*range(48, 40, -1), *range(31, 39))),
)
PRIMARY_TEETH = (
    ("Верхняя", (*range(55, 50, -1), *range(61, 66))),
    ("Нижняя", (*range(85, 80, -1), *range(71, 76))),
)
WIDTH = 165 * mm
LINE = colors.HexColor("#B9C2C9")
PANEL = colors.HexColor("#F0F4F6")
TEXT = ParagraphStyle("058Body", fontName=REGULAR, fontSize=9, leading=12, splitLongWords=True)
LABEL = ParagraphStyle("058Label", parent=TEXT, fontName=BOLD)
SECTION = ParagraphStyle("058Section", parent=LABEL, spaceBefore=5, spaceAfter=3, keepWithNext=True)
SMALL = ParagraphStyle("058Small", parent=TEXT, fontSize=8, leading=10.5)


def render_form_058_draft(*, context, tooth_findings, created_at, diary=()):
    """Render the 058/у draft from an already authorized clinical snapshot."""
    form = build_form_058_data(context=context, tooth_findings=tooth_findings)
    if not form["ready"]:
        raise DocumentRenderUnavailable()
    source = form["source"]
    started = parse_datetime(source["started_at"])
    birth = parse_date(form["profile"]["date_of_birth"])
    if started is None or started.utcoffset() is None or birth is None:
        raise DocumentRenderUnavailable()
    zone = ZoneInfo(source["timezone"])
    local = started.astimezone(zone)
    first_date = diary[0].started_at.astimezone(zone).date() if diary else local.date()
    if birth > first_date:
        raise DocumentRenderUnavailable()
    profile = _profile_values(form["profile"], birth, first_date)
    clinical = form["clinical"]
    exams = [(label, _clinical_value(clinical, field)) for label, field in EXAM_FIELDS]
    exams[4] = (exams[4][0], _join_lines(exams[4][1],
        *(f"{label}: {value}" for label, field in (("Аллергии", "allergies"), ("Противопоказания", "contraindications"))
          if (value := _clinical_value(clinical, field)))))
    details = [_tooth_detail(finding) for finding in tooth_findings]
    history = [(f"{visit.started_at.astimezone(zone):%d.%m.%Y %H:%M}", visit.note, visit.diagnosis,
                f"{visit.clinician_name}\nID {visit.clinician_id}") for visit in diary]
    plan = _join_lines(_clinical_value(clinical, "plan"),
        *(_plan_step(step) for step in clinical.get("plan_steps", ())))
    result = _join_lines(_clinical_value(clinical, "procedures"), _clinical_value(clinical, "epicrisis"),
        *(_procedure_text(item) for item in clinical.get("procedure_items", ())))
    tail = [("План обследования, лечения", plan), ("Результаты лечения (эпикриз)", result),
            ("Рекомендации", _clinical_value(clinical, "recommendations"))]
    clinician = form["doctor"]["name"]
    text = _join_lines(*profile, *(value for _, value in exams), *details,
        *(value for row in history for value in row), *(value for _, value in tail), clinician)
    heading = f"Форма 058/у · Медицинская карта № {source['record_number']}"
    child_exam = clinical.get(CHILD_EXAM_KEY)
    clinic = tuple(filter(None, (form["business"].get("name"), form["branch"].get("name"))))
    return render_draft_pdf(DraftPrintData(title=heading, text=text, clinic_lines=clinic, identity_lines=(),
        created_at=created_at, language="ru"), body_layout=lambda: _layout(
            local, first_date, profile, exams, tooth_findings, details, history, tail, clinician)
            + (_child_sheet(child_exam, source['record_number'], local) if child_exam else []))


def _profile_values(profile, birth, first_date):
    age = first_date.year - birth.year - ((first_date.month, first_date.day) < (birth.month, birth.day))
    return (
        profile["iin"], profile["full_name"], f"{birth:%d.%m.%Y}",
        {"male": "Мужской", "female": "Женский"}.get(profile["sex"], profile["sex"]),
        f"{age} · на дату первого осмотра", profile["nationality"] or "",
        {"city": "Города", "village": "Села"}.get(profile["settlement_type"], profile["settlement_type"] or ""),
        profile["address"], _join_lines(profile["workplace"], profile["position"], profile["education"]),
        _join_lines(profile["insurer"], profile["policy_number"]),
    )


def _join_lines(*values):
    return "\n".join(value for value in values if value)


def _clinical_value(clinical, field):
    reason = clinical.get("not_applicable", {}).get(field)
    return clinical.get(field, "").strip() or (f"Неприменимо ({reason})" if reason else "")


def _plan_step(step):
    description = step["description"].strip() or (step.get("visit_step") or {}).get("service_name", "")
    return " · ".join(filter(None, (description, ", ".join(map(str, step.get("teeth", ()))))))


def _procedure_text(item):
    return " · ".join(filter(None, (item["service_name"], ", ".join(map(str, item["teeth"])), item["description"])))


def _tooth_detail(finding):
    parts = dict.fromkeys(filter(None, (finding["surface"], TOOTH_LABELS.get(finding["status"]),
        finding["diagnosis"], finding["observation"])))
    return f"Зуб {finding['tooth']}: " + " · ".join(parts)


def _p(value, style=TEXT):
    return Paragraph(_literal(value or "—"), style)


def _table(rows, widths, *, repeat_header=False):
    table = LongTable(rows, colWidths=widths, repeatRows=int(repeat_header), splitInRow=1, hAlign="LEFT")
    commands = [
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("TOPPADDING", (0, 0), (-1, -1), 4),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ("LINEBELOW", (0, 0), (-1, -1), 0.45, LINE),
    ]
    if repeat_header:
        commands.append(("BACKGROUND", (0, 0), (-1, 0), PANEL))
    table.setStyle(TableStyle(commands))
    return table


def _tooth_formula(findings):
    codes = {}
    for finding in findings:
        tooth = finding["tooth"]
        if finding["status"] == "caries":
            codes[tooth] = "C"
        else:
            codes.setdefault(tooth, "*")
    has_primary = any(tooth in codes for _, teeth in PRIMARY_TEETH for tooth in teeth)
    if not has_primary:
        return [_teeth_table(PERMANENT_TEETH, codes)]

    formula = []
    if any(tooth in codes for _, teeth in PERMANENT_TEETH for tooth in teeth):
        formula.extend((_p("Постоянные зубы", SMALL), _teeth_table(PERMANENT_TEETH, codes), Spacer(1, 2 * mm)))
    formula.extend((_p("Молочные зубы", SMALL), _teeth_table(PRIMARY_TEETH, codes)))
    return formula


def _teeth_table(jaws, codes):
    rows = []
    for jaw, teeth in jaws:
        rows.append([jaw, *teeth])
        rows.append(["Состояние", *(codes.get(tooth, "") for tooth in teeth)])
    columns = len(jaws[0][1])
    table = Table(rows, colWidths=[23 * mm, *[(WIDTH - 23 * mm) / columns] * columns], hAlign="LEFT", splitByRow=0)
    table.setStyle(TableStyle([
        ("FONTNAME", (0, 0), (-1, -1), REGULAR),
        ("FONTSIZE", (0, 0), (-1, -1), 7),
        ("LEFTPADDING", (0, 0), (-1, -1), 2),
        ("RIGHTPADDING", (0, 0), (-1, -1), 2),
        ("ALIGN", (1, 0), (-1, -1), "CENTER"),
        ("BACKGROUND", (0, 0), (-1, 0), PANEL),
        ("BACKGROUND", (0, 2), (-1, 2), PANEL),
        ("GRID", (0, 0), (-1, -1), 0.4, LINE),
    ]))
    return table


def _layout(local, first_date, profile, exams, findings, details, history, tail, clinician):
    story = [_p("Медицинская карта стоматологического пациента (включая санацию)", LABEL),
             _p(f"Дата {first_date:%d.%m.%Y} · Осмотр на {local:%d.%m.%Y %H:%M}", SMALL), Spacer(1, 2 * mm)]
    rows = [[_p(f"{number}. {label}", SMALL), _p(value)]
            for number, (label, value) in enumerate(zip(PROFILE_LABELS, profile, strict=True), 1)]
    story.append(_table(rows, [72 * mm, WIDTH - 72 * mm]))
    for number, (label, value) in enumerate(exams, 11):
        story.extend((_p(f"{number}. {label}", SECTION), _p(value)))
        if number == 15:
            story.append(KeepTogether([Spacer(1, 2 * mm), _p("Осмотр полости рта, состояние зубов", LABEL),
                *_tooth_formula(findings), _p("C: кариес. *: см. запись ниже. Пустая клетка: отметка не внесена.", SMALL)]))
            story.extend(_p(detail, SMALL) for detail in details)
    story.extend((CondPageBreak(37 * mm), _p("19. Дневниковые записи", SECTION)))
    if history:
        headers = [_p(title, LABEL) for title in ("Дата", "Текст осмотра", "Диагноз", "ФИО врача и идентификатор")]
        story.append(_table([headers, *[[_p(value) for value in row] for row in history]],
            [24 * mm, 65 * mm, 35 * mm, WIDTH - 124 * mm], repeat_header=True))
    else:
        story.append(_p("Дневник формируется после завершения осмотра."))
    for number, (label, value) in enumerate(tail, 20):
        story.extend((_p(f"{number}. {label}", SECTION), _p(value)))
    story.extend((Spacer(1, 3 * mm), KeepTogether([_table(
        [[_p("Лечащий врач", LABEL), _p("Заведующий отделением", LABEL)],
         [_p(f"{clinician} · без подписи", SMALL), _p("Без подписи", SMALL)]], [WIDTH / 2] * 2)])))
    return story


def _child_sheet(exam, record_number, local):
    story = [PageBreak(), _p(CHILD_TITLE, SECTION),
             _p(f"Карта № {record_number} · {local:%d.%m.%Y %H:%M}", SMALL)]
    for section, fields in CHILD_SECTIONS:
        story.append(_p(section, SECTION))
        story.append(_table([[_p(label, SMALL), _p(exam.get(key))] for key, label in fields],
                            [72 * mm, WIDTH - 72 * mm]))
    return story
