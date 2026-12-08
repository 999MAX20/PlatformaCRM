from reportlab.lib import colors
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import PageBreak, Paragraph, Spacer, Table, TableStyle

from .document_pdf import BOLD, REGULAR, DraftPrintData, _literal, render_draft_pdf
from .form_057_courses import COURSE_GRAPHS
from .form_057_orthodontics import (
    COMPLETED_TOTAL_GRAPH, COMPLETION_GRAPHS, INSTALLATION_GRAPHS, ORTHODONTIC_COLUMNS, ORTHOPEDIC_GRAPH, QUALITY_KEYS,
)
from .form_057_prosthetics import (
    DELIVERY_LABELS, DELIVERY_REVIEW, GRAPH_LABELS as PROSTHETIC_GRAPH_LABELS,
    IMPLANT_BRIDGE_LABELS, IMPLANT_BRIDGE_REVIEW,
)


FILLING_LABELS = {8: "Поверхностный кариес", 9: "Средний кариес", 10: "Глубокий кариес",
                  11: "Пульпит", 12: "Периодонтит", 13: "Некариозные поражения"}


def _filling_rows(fillings):
    entries = [(day["date"].strftime("%d.%m.%Y"), row) for day in fillings["days"]
               for row in day["counts"] if row["total"]]
    entries.extend(("Итого", row) for row in fillings["totals"])
    return [(date, f"{row['graph']}. {FILLING_LABELS[row['graph']]}",
             *(str(row[key]) if row[key] is not None else "—" for key in ("permanent", "primary", "total")))
            for date, row in entries]


def _visit_rows(statistics):
    headers = ("Дата", "4. Другие льготные группы", "5. Первичные", "6. Первичные до 14 лет", "Повторные",
               "7. Пломб всего")

    def line(day, row):
        def count(key, gap):
            return f"от {row[key]}" if row[gap] else str(row[key])

        return (day, count("benefit", "unknown_benefit"), count("primary", "unknown_kind"),
                count("primary_child", "unknown_primary_child"), count("repeat", "unknown_kind"), str(row["graph_7"]))

    return [headers, *(line(row["date"].strftime("%d.%m.%Y"), row) for row in statistics["days"]),
            line("Итого", statistics["totals"])]


def _prevention_rows(prevention):
    headers = ("Дата", "14. Осмотрено планово", "15. Нуждалось в санации", "16. Завершили санацию")
    data = [(row["date"].strftime("%d.%m.%Y"), row) for row in prevention["days"]]
    data.append(("Итого", prevention["totals"]))
    return [headers, *((day, *(str(row[key]) for key in ("examined", "needed", "completed")))
                       for day, row in data)]


def _surgery_rows(report, columns):
    headers = ("Дата", *(heading for _, heading in columns))
    rows = [(row["date"].strftime("%d.%m.%Y"), row) for row in report["days"]]
    rows.append(("Итого", report["totals"]))
    return [headers, *((day, *(str(row[key]) for key, _ in columns)) for day, row in rows)]


def _course_rows(courses):
    daily = [(day["date"].strftime("%d.%m.%Y"), item) for day in courses["days"]
             for item in day["counts"] if item["total"]]
    daily.extend(("Итого", item) for item in courses["totals"])
    return [("Дата", "Графа и категория", "Курсов"), *(
        (day, f"{item['graph']}. {COURSE_GRAPHS[item['category']][1]}", str(item["total"]))
        for day, item in daily)]


def _orthodontic_work_rows(work):
    labels = dict(INSTALLATION_GRAPHS.values())
    labels[ORTHOPEDIC_GRAPH] = "В том числе ортопедические протезы"
    rows = [("Дата", "Графа и тип конструкции", "Единиц")]
    sections = [(day["date"].strftime("%d.%m.%Y"), day) for day in work["days"]]
    sections.append(("Итого", work["totals"]))
    for day, data in sections:
        for item in data["counts"]:
            graph, count = item["graph"], item["total"]
            provisional = graph == ORTHOPEDIC_GRAPH and data["unknown_orthopedic"]
            if day == "Итого" or count or provisional:
                rows.append((day, f"{graph}. {labels[graph]}", f"от {count}" if provisional else str(count)))
    return rows


def _orthodontic_completion_rows(completion):
    labels = dict(COMPLETION_GRAPHS.values())
    labels[COMPLETED_TOTAL_GRAPH] = "Завершили лечение, всего"
    rows = [("Дата", "Графа и вид аномалии", "Лиц")]
    for day in completion["days"]:
        rows.extend((day["date"].strftime("%d.%m.%Y"), f"{row['graph']}. {labels[row['graph']]}", str(row["total"]))
                    for row in day["counts"] if row["total"])
    rows.extend(("Итого", f"{row['graph']}. {labels[row['graph']]}", str(row["total"]))
                for row in completion["totals"])
    return rows


def _orthodontic_sheet(data, *, identity, body, label, table_style):
    def detail_table(rows):
        result = Table([[Paragraph(_literal(value), label if index == 0 or row[0] == "Итого" else body)
                         for value in row] for index, row in enumerate(rows)],
                       colWidths=[28 * mm, 115 * mm, 21 * mm], repeatRows=1, hAlign="LEFT")
        result.setStyle(table_style)
        return result

    headers = ("1. Дата", *(title for _, title in ORTHODONTIC_COLUMNS))
    rows = [(item["date"].strftime("%d.%m.%Y"), item) for item in data["days"]]
    rows.append(("Итого", data["totals"]))
    rows = [headers, *((day, *(str(item[key]) for key, _ in ORTHODONTIC_COLUMNS)) for day, item in rows)]
    table = Table([[Paragraph(_literal(value), label if index in (0, len(rows) - 1) else body)
                    for value in row] for index, row in enumerate(rows)],
                  colWidths=[25 * mm, 18 * mm, 18 * mm, 18 * mm, 18 * mm, 18 * mm, 26 * mm, 23 * mm],
                  repeatRows=1, hAlign="LEFT")
    table.setStyle(table_style)
    elements = [PageBreak(), Paragraph("Вкладной лист 057/у · Ведомость стоматолога-ортодонта", label),
                *(Paragraph(_literal(line), body) for line in identity), Spacer(1, 4 * mm),
                table, Spacer(1, 3 * mm),
                Paragraph("Дети до 14 лет включительно. Учтены подтверждённые ортодонтические визиты "
                          "и первая постановка пациента под наблюдение в клинике.", body)]
    missing = data["totals"]
    if any(missing[key] for key in QUALITY_KEYS):
        elements.append(Paragraph(
            f"Визитов без типа проживания: {missing['unknown_residence']}. "
            f"Без известного возраста: {missing['unknown_age']}. "
            f"Постановок без известного возраста: {missing['unknown_enrollment_age']}.", body))
    if work := data.get("work"):
        elements.extend([Spacer(1, 4 * mm), Paragraph("Графы 9–16. Фактически установленные конструкции", label),
                         detail_table(_orthodontic_work_rows(work)), Spacer(1, 3 * mm)])
        if unknown := work["totals"]["unknown_orthopedic"]:
            elements.append(Paragraph(f"Протезов без подтверждённой подгруппы — {unknown}. "
                                      "Графа 16 показывает подтверждённый минимум.", body))
    section_title = ParagraphStyle("057CompletionHeading", parent=label, keepWithNext=True)
    elements.extend([Spacer(1, 4 * mm), Paragraph("Графы 17–22. Завершённое ортодонтическое лечение", section_title)])
    if completion := data.get("completion"):
        elements.extend([detail_table(_orthodontic_completion_rows(completion)), Spacer(1, 3 * mm),
                         Paragraph("Каждого пациента учитываем один раз в каждой графе за выбранный период.", body)])
    else:
        elements.append(Paragraph("За период нет подтверждённых завершений ортодонтического лечения.", body))
    elements.extend([Spacer(1, 3 * mm),
                     Paragraph("23. Общая стоимость работ — сумма ожидает подтверждения методики.", body)])
    return elements


def _prosthetic_table(data, headings, widths, *, body, label, table_style, notes=()):
    def line(day, row):
        partial = {8, 25}
        if row.get("unknown_residence"):
            partial.add(3)
        if row.get("unknown_implant_material"):
            partial.update((12, 13, 14))
        if row.get("unknown_bridge_material"):
            partial.update((18, 19))
        if row.get("unknown_funding_recipients"):
            partial.add(27)
        counts = []
        for item in row["counts"]:
            total = item["total"]
            if total is None:
                counts.append("—")
            else:
                prefix = "от " if item["graph"] in partial else ""
                counts.append(f"{prefix}{total}")
        return (day, *counts)

    rows = [line(row["date"].strftime("%d.%m.%Y"), row) for row in data["days"]]
    rows.append(line("Итого", data["totals"]))
    small_heading = ParagraphStyle("057ProstheticCell", parent=label, fontSize=7.5, leading=10)
    cells = [[Paragraph(f"{graph}.<br/>{_literal(title)}", small_heading)
              if graph is not None else Paragraph(_literal(title), small_heading) for graph, title in headings]]
    cells.extend([Paragraph(_literal(value), small_heading if row[0] == "Итого" else body) for value in row]
                 for row in rows)
    if notes:
        cells.append([[Paragraph(_literal(note), body) for note in notes], *[""] * (len(headings) - 1)])
    table = Table(cells, colWidths=[width * mm for width in widths],
                  repeatRows=1, hAlign="LEFT")
    table.setStyle(table_style)
    table.setStyle(TableStyle([("LEFTPADDING", (0, 0), (-1, 0), 3),
                               ("RIGHTPADDING", (0, 0), (-1, 0), 3)]))
    if notes:
        table.setStyle(TableStyle([
            ("SPAN", (0, -1), (-1, -1)),
            ("NOSPLIT", (0, -2), (-1, -1)),
            ("TOPPADDING", (0, -1), (-1, -1), 8),
            ("BACKGROUND", (0, -2), (-1, -2), colors.HexColor("#E5F2EF")),
            ("BACKGROUND", (0, -1), (-1, -1), colors.white),
        ]))
    return table


def _prosthetic_sheet(data, *, identity, body, label, table_style):
    headings = ("Дата", "Визиты", "Иногор.", "Коронки", "Металл", "Штамп.", "Литьё", "Пластм.", "Виниры", "Керам.")
    table = _prosthetic_table(data, tuple(enumerate(headings, start=1)),
        (25, 15, 17, 16, 15, 15, 13, 16, 14, 18), body=body, label=label, table_style=table_style)
    totals = data["totals"]
    legend = " · ".join(f"{graph}. {PROSTHETIC_GRAPH_LABELS[graph]}" for graph in range(5, 11))
    result = [
        PageBreak(), Paragraph("Вкладной лист 057/у · Ведомость стоматолога-ортопеда", label),
        *(Paragraph(_literal(line), body) for line in identity), Spacer(1, 4 * mm), table, Spacer(1, 3 * mm),
        Paragraph(_literal(legend), body), Spacer(1, 2 * mm),
        Paragraph(f"Визитов с неизвестным статусом проживания: {totals['unknown_residence']}. "
                  f"Металлических коронок без подтипа: {totals['metal_without_subtype']}.", body),
        Paragraph("Графа 4 содержит подтверждённые одиночные коронки на собственных зубах. "
                  "Виниры показаны отдельно. В графе 8 пока учтены только подтверждённые пластмассовые коронки.", body),
        Paragraph("Методика графы 5 и вложенных подграф, связь графы 4 с винирами и классификация "
                  "иногородних ожидают сверки с клиникой.", body),
    ]
    if work := data.get("implant_bridge"):
        work_headings = ("Коронки", "М/к", "Циркон", "Ц/к", "Мосты", "Литьё", "Литьё", "М/к", "Ц/к")
        heading_style = ParagraphStyle("057ImplantBridgeHeading", parent=label, keepWithNext=True)
        work_totals = work["totals"]
        result.extend([
            Spacer(1, 4 * mm), Paragraph("Графы 11–19. Коронки на имплантатах и мостовидные протезы", heading_style),
            _prosthetic_table(work, ((None, "Дата"), *enumerate(work_headings, start=11)),
                (25, 18, 15, 15, 15, 16, 15, 15, 15, 15), body=body, label=label, table_style=table_style),
            Spacer(1, 3 * mm),
            Paragraph(_literal(" · ".join(f"{graph}. {IMPLANT_BRIDGE_LABELS[graph]}"
                                          for graph in (12, 13, 14, 18, 19))), body),
            Paragraph(f"Единиц в установленных мостах: {work_totals['bridge_units']}. "
                      f"Без подтверждённого материала: коронок — {work_totals['unknown_implant_material']}, "
                      f"единиц мостов — {work_totals['unknown_bridge_material']}.", body),
            Paragraph(_literal(IMPLANT_BRIDGE_REVIEW), body),
        ])
    if delivery := data.get("delivery"):
        delivery_headings = ("Штифты", "Част. пласт.", "Полн. пластм.", "Аттачм.", "Кламмеры",
                             "Полн. пласт.", "Получили", "Бесплатно")
        heading_style = ParagraphStyle("057ProstheticDeliveryHeading", parent=label, keepWithNext=True)
        notes = (
            " · ".join(f"{graph}. {DELIVERY_LABELS[graph]}" for graph in range(20, 26)),
            "Графы 26 и 27 считают людей один раз за день и отдельно один раз за весь период.",
            f"Получателей без подтверждённого статуса бесплатной выдачи: "
            f"{delivery['totals']['unknown_funding_recipients']}.",
            DELIVERY_REVIEW,
        )
        result.extend([
            Spacer(1, 4 * mm), Paragraph("Графы 20–27. Съёмные протезы и получатели", heading_style),
            _prosthetic_table(delivery, ((None, "Дата"), *enumerate(delivery_headings, start=20)),
                (24, 15, 18, 18, 17, 18, 19, 17, 18), body=body, label=label, table_style=table_style, notes=notes),
        ])
    return result


def render_form_057_pdf(*, business, doctor_name, branch_names, date_from, date_to, report, created_at):
    heading = "Форма 057/у · Сводная ведомость"
    fillings = report.get("fillings")
    statistics = report["visit_statistics"]
    prevention = report["prevention"]
    surgery = report.get("surgery")
    courses = report.get("courses")
    orthodontics = report.get("orthodontics")
    prosthetics = report.get("prosthetics")
    coverage = "1–16" if fillings else "1–7, 14–16"
    if courses:
        coverage += ", 21–28"
    clinic_lines = (business.name,)
    details = (
        f"Врач: {doctor_name}",
        f"Период: {date_from:%d.%m.%Y} – {date_to:%d.%m.%Y} ({business.timezone})",
        f"Филиалы: {', '.join(branch_names)}",
        f"Расчёт граф {coverage}. Остальные графы ожидают подтверждения источников и правил учёта.",
    )
    headers = ("1. Дата", "2. Посещений", "3. Дети до 14 лет", "Посещений без данных о возрасте")

    def counts(visits, children, unknown):
        return str(visits), f"от {children}" if unknown else str(children), str(unknown)

    rows = [(row["date"].strftime("%d.%m.%Y"), *counts(row["visits"], row["child_visits"], row["unknown_age_visits"]))
            for row in report["rows"]]
    total = ("Всего за период", *counts(report["total_visits"], report["total_child_visits"],
                                      report["total_unknown_age_visits"]))
    note = "При отсутствии возраста число детских посещений может быть выше указанного."
    text = "\n".join((*headers, *total, note))

    def layout():
        body = ParagraphStyle("057Body", fontName=REGULAR, fontSize=9, leading=12)
        label = ParagraphStyle("057Label", parent=body, fontName=BOLD)
        table = Table([[Paragraph(_literal(value), label if index in (0, len(rows) + 1) else body)
                        for value in row] for index, row in enumerate([headers, *rows, total])],
                      colWidths=[42 * mm, 32 * mm, 38 * mm, 52 * mm], repeatRows=1, hAlign="LEFT")
        totals_style = TableStyle([
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#E5F2EF")),
            ("BACKGROUND", (0, -1), (-1, -1), colors.HexColor("#E5F2EF")),
            ("LINEBELOW", (0, 0), (-1, -1), 0.4, colors.HexColor("#C9D6D3")),
        ])
        table.setStyle(totals_style)
        elements = [table, Spacer(1, 3 * mm), Paragraph(_literal(note), body)]
        visit_table = Table([[Paragraph(_literal(value), label if index in (0, len(statistics["days"]) + 1) else body)
                              for value in row] for index, row in enumerate(_visit_rows(statistics))],
                            colWidths=[25 * mm, 33 * mm, 22 * mm, 31 * mm, 23 * mm, 30 * mm],
                            repeatRows=1, hAlign="LEFT")
        visit_table.setStyle(totals_style)
        elements.extend([Spacer(1, 4 * mm), visit_table, Spacer(1, 3 * mm),
            Paragraph(_literal("Графы 4–6 и повторные: по подтверждённым отметкам осмотра. "
                               "«От» означает, что часть данных не подтверждена."), body),
            Paragraph(_literal("Графа 7 — сумма граф 8–13 по постоянным и молочным зубам."), body)])
        if fillings:
            section = "Графы 8–13. Подтверждённые пломбирования с указанным показанием"
            headers_fillings = ("Дата", "Графа и показание", "Постоянные", "Молочные", "Всего")
            filling_rows = [[Paragraph(section, label), "", "", "", ""]]
            filling_rows.extend([Paragraph(_literal(value), label if index == 0 else body) for value in row]
                                for index, row in enumerate([headers_fillings, *_filling_rows(fillings)]))
            filling_table = Table(filling_rows, colWidths=[27 * mm, 61 * mm, 27 * mm, 25 * mm, 24 * mm],
                                  repeatRows=2, hAlign="LEFT")
            filling_table.setStyle(TableStyle([
                ("SPAN", (0, 0), (-1, 0)),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("BACKGROUND", (0, 1), (-1, 1), colors.HexColor("#E5F2EF")),
                ("LINEBELOW", (0, 1), (-1, -1), 0.4, colors.HexColor("#C9D6D3")),
            ]))
            elements.extend([Spacer(1, 4 * mm), filling_table])
        prevention_table = Table([[Paragraph(_literal(value), label if index in (0, len(prevention["days"]) + 1) else body)
                                   for value in row] for index, row in enumerate(_prevention_rows(prevention))],
                                 colWidths=[31 * mm, 43 * mm, 45 * mm, 45 * mm], repeatRows=1, hAlign="LEFT")
        prevention_table.setStyle(totals_style)
        elements.extend([Spacer(1, 4 * mm), Paragraph("Плановые осмотры и санация", label), prevention_table,
            Spacer(1, 3 * mm), Paragraph("Число пациентов с подтверждёнными отметками. "
                                        "Каждого пациента учитываем один раз в каждой графе за период. "
                                        "В графу 16 входят результаты этого периода, "
                                        "в том числе по осмотрам до его начала.", body)])
        missing = prevention["totals"]
        if any(missing[key] for key in ("unknown_exam", "unknown_need", "unlinked_outcomes")):
            elements.append(Paragraph(
                f"Без отметки об осмотре: {missing['unknown_exam']}. "
                f"Без оценки нуждаемости: {missing['unknown_need']}. "
                f"Исходы без подтверждённого осмотра: {missing['unlinked_outcomes']}.", body))
        if courses:
            course_rows = _course_rows(courses)
            course_table = Table([[Paragraph(_literal(value), label if index == 0 or row[0] == "Итого" else body)
                                   for value in row] for index, row in enumerate(course_rows)],
                                 colWidths=[31 * mm, 112 * mm, 21 * mm], repeatRows=1, hAlign="LEFT")
            course_table.setStyle(totals_style)
            elements.extend([Spacer(1, 4 * mm), Paragraph("Графы 21–28. Завершённые курсы лечения", label),
                             course_table, Spacer(1, 3 * mm),
                             Paragraph("Курс учитывается один раз, на дату визита с подтверждённым завершением.", body)])
        if surgery:
            removals = (("removed", "Удалено зубов"), ("permanent", "Постоянных"), ("primary", "Молочных"),
                        ("periodontal", "Из-за заболеваний пародонта"))
            operations = (("emergency", "Экстренные операции"), ("planned", "Плановые операции"),
                          ("implants", "Установленные имплантаты"))
            elements.extend([Spacer(1, 4 * mm), Paragraph("Хирургические вмешательства", label)])
            for columns, widths in ((removals, (31, 27, 28, 26, 52)), (operations, (31, 44, 43, 46))):
                surgery_rows = _surgery_rows(surgery, columns)
                surgery_table = Table([[Paragraph(_literal(value), label if index in (0, len(surgery_rows) - 1) else body)
                                        for value in row] for index, row in enumerate(surgery_rows)],
                                      colWidths=[width * mm for width in widths], repeatRows=1, hAlign="LEFT")
                surgery_table.setStyle(totals_style)
                elements.extend([surgery_table, Spacer(1, 3 * mm)])
            surgery_note = "Хирургический учёт по подтверждённым работам. Привязка к спорным номерам граф ожидает уточнения."
            elements.append(Paragraph(_literal(surgery_note), body))
            if surgery["totals"]["unknown_reason"]:
                elements.append(Paragraph(f"Удалений без подтверждённой причины: {surgery['totals']['unknown_reason']}.", body))
        if orthodontics:
            elements.extend(_orthodontic_sheet(orthodontics, identity=(*clinic_lines, *details[:3]),
                body=body, label=label, table_style=totals_style))
        if prosthetics:
            elements.extend(_prosthetic_sheet(prosthetics, identity=(*clinic_lines, *details[:3]),
                body=body, label=label, table_style=totals_style))
        return elements

    return render_draft_pdf(DraftPrintData(title=heading, text=text, clinic_lines=clinic_lines,
        identity_lines=details, created_at=created_at, language="ru"), body_layout=layout)
