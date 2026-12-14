from datetime import datetime, timezone
from unittest import TestCase

from rest_framework.exceptions import ValidationError

from .document_layout import build_document_layout, grid
from .document_rendering import render_approved_document


WHEN = datetime(2026, 12, 13, 7, 30, tzinfo=timezone.utc)
STYLE = {"bold": True, "italic": True, "underline": True, "align": "center"}


def example():
    return {
        "template": {"title": "Индивидуальный план лечения",
            "text": "План\nЛечение по этапам\n\nУчастник | ФИО\nПациент | {{patient.full_name}}\nВрач | {{doctor.full_name}}"
                    "\n\n{{clinical.plan_steps}}\n\nСледующий приём"},
        "layout": {"schema": 1, "blocks": [
            {"kind": "section", "title": "План", "text": "Лечение по этапам", "style": STYLE},
            {"kind": "table", "headers": ["Участник", "ФИО"],
             "rows": [["Пациент", "{{patient.full_name}}"], ["Врач", "{{doctor.full_name}}"]]},
            {"kind": "plan"}, {"kind": "text", "text": "Следующий приём",
                               "style": {**STYLE, "bold": False, "align": "right"}},
        ]},
        "metadata": {"language": "ru"},
    }


def context():
    return {"patient_identity": {"full_name": "Айлин | {{doctor.full_name}}", "iin": None, "demographics": {}},
        "encounter_source": {"timezone": "Asia/Almaty", "record_number": "МК-7"},
        "doctor": {"name": "Арман Сериков"}, "business": dict.fromkeys(("name", "legal_name", "tax_id", "address", "phone"), ""),
        "branch": dict.fromkeys(("name", "address", "city", "phone"), ""),
        "clinical": {"plan_steps": [{"teeth": [16, 17], "description": "Первый этап\nПродолжение | строки"},
                                    {"description": "Бақылау <b> & {{patient.full_name}}"}]}}


def render(data=None, source=None):
    return render_approved_document(source or example(), data if data is not None else context(), started_at=WHEN)


class DocumentLayoutTests(TestCase):
    def test_cells_are_literal_and_dedicated_steps_are_rows(self):
        prepared = render()
        body = prepared["document_layout"]
        heading, table, plan, text = body["blocks"]
        self.assertEqual(heading["style"], STYLE)
        self.assertEqual(table["rows"][0][1], ["", "Айлин | {{doctor.full_name}}", ""])
        self.assertEqual(table["rows"][1][1], ["", "Арман Сериков", ""])
        self.assertEqual(plan["rows"][0], [["1"], ["16, 17"], ["Первый этап\nПродолжение | строки"]])
        self.assertEqual(plan["rows"][1], [["2"], ["—"], ["Бақылау <b> & {{patient.full_name}}"]])
        self.assertEqual(text["style"]["align"], "right")
        self.assertEqual(grid(plan, body["language"])[0], [["Этап"], ["Зубы"], ["Описание"]])
        self.assertIn("1. [FDI: 16, 17] Первый этап", prepared["document_text"])

    def test_blank_plan_and_unfilled_template_do_not_invent_patient_data(self):
        data = context()
        data["clinical"] = {}
        result = render(data)
        self.assertEqual(result["missing_fields"], ["clinical.plan_steps"])
        self.assertEqual(result["document_layout"]["blocks"][2]["rows"], [])
        source = example()
        template = source["template"]["text"]
        raw = build_document_layout(source["layout"], template, template)
        self.assertEqual(raw["blocks"][2]["rows"], [[["№"], ["FDI"], ["", "{{clinical.plan_steps}}"]]])
        self.assertEqual(raw["blocks"][1]["rows"][1][1], ["", "{{doctor.full_name}}", ""])

    def test_free_text_corrections_never_restore_old_cell_contents(self):
        source = example()
        old = render()["document_text"]

        def transfer(new):
            return build_document_layout(source["layout"], source["template"]["text"], new,
                                         context=context(), started_at=WHEN)
        layout = transfer(old.replace("Арман Сериков", "Бекжан Омаров").replace("Следующий приём", "Повторный визит"))
        self.assertEqual(layout["blocks"][1]["rows"][1][1], ["Бекжан Омаров"])
        self.assertNotIn("Арман Сериков", str(layout))
        self.assertEqual(layout["blocks"][3]["text"], ["Повторный визит"])
        multiline = transfer(old.replace("Первый этап", "Изменено\nСохраняем строки"))
        self.assertEqual(multiline["blocks"][2]["rows"][0][2], ["Изменено\nСохраняем строки\nПродолжение | строки"])
        self.assertIsNone(transfer(old.replace("16, 17", "46")))
        self.assertIsNone(transfer("Врач заменил весь документ"))
        self.assertIsNone(transfer(old.replace("Участник | ФИО", "Реквизиты")))

    def test_layout_is_not_guessed_from_pipes_or_markup(self):
        source = example()
        del source["layout"]
        self.assertNotIn("document_layout", render(source=source))
        malformed = example()
        malformed["layout"]["blocks"][1]["rows"][0].pop()
        with self.assertRaises(ValidationError):
            render(source=malformed)


def print_data(source=None, data=None, *, raw=False, language="ru"):
    from .document_pdf import DraftPrintData
    source = source or example()
    text = source["template"]["text"]
    if raw:
        layout = build_document_layout(source["layout"], text, text, language=source["metadata"]["language"])
    else:
        prepared = render(data, source)
        text, layout = prepared["document_text"], prepared["document_layout"]
    return DraftPrintData(source["template"]["title"], text, (), (), WHEN, language, layout=layout)


def expanded_header(count):
    source, values = example(), context()
    source["layout"]["blocks"] = [{
        "kind": "table", "headers": ["Контроль", "{{clinical.plan_steps}}"], "rows": [["1", "Ответственный"]],
    }]
    source["template"]["text"] = "Контроль | {{clinical.plan_steps}}\n1 | Ответственный"
    values["clinical"]["plan_steps"] = [
        {"teeth": [16], "description": f"Строка-{index:03} описание"} for index in range(count)
    ]
    return print_data(source, values)


class WordLayoutTests(TestCase):
    def test_oversized_header_flows_once_instead_of_being_pinned_to_every_page(self):
        from io import BytesIO
        from docx import Document
        from .document_docx import render_draft_docx

        doc = Document(BytesIO(render_draft_docx(expanded_header(70))))
        first = doc.tables[0].rows[0]
        self.assertEqual(first.cells[1].text.count("Строка-"), 70)
        self.assertFalse(first._tr.xpath("./w:trPr/w:tblHeader | ./w:trPr/w:cantSplit"))
        self.assertIs(first.cells[1].paragraphs[0].paragraph_format.keep_with_next, False)
        self.assertTrue(first.cells[1].paragraphs[0].runs[0].bold)

    def test_native_grids_and_style_runs_match_the_preview(self):
        from io import BytesIO
        from docx import Document
        from docx.enum.text import WD_ALIGN_PARAGRAPH
        from .document_docx import render_draft_docx
        body = render_draft_docx(print_data())
        self.assertEqual(body, render_draft_docx(print_data()))
        doc = Document(BytesIO(body))
        self.assertEqual(len(doc.tables), 2)
        table, plan = doc.tables
        self.assertEqual([c.text for c in table.rows[0].cells], ["Участник", "ФИО"])
        self.assertEqual(table.cell(1, 1).text, "Айлин | {{doctor.full_name}}")
        self.assertEqual(table.cell(2, 1).text, "Арман Сериков")
        self.assertEqual([c.text for c in plan.rows[0].cells], ["Этап", "Зубы", "Описание"])
        self.assertEqual([c.text for c in plan.rows[1].cells], ["1", "16, 17", "Первый этап\nПродолжение | строки"])
        self.assertEqual([c.text for c in plan.rows[2].cells], ["2", "—", "Бақылау <b> & {{patient.full_name}}"])
        self.assertGreater(plan.columns[-1].width, plan.columns[0].width * 3)
        self.assertTrue(all(t.rows[0]._tr.xpath("./w:trPr/w:tblHeader") for t in doc.tables))
        self.assertTrue(all(t.cell(0, 0)._tc.xpath("./w:tcPr/w:shd") for t in doc.tables))
        self.assertEqual(doc.paragraphs[0].alignment, WD_ALIGN_PARAGRAPH.CENTER)
        self.assertEqual(doc.paragraphs[1].alignment, WD_ALIGN_PARAGRAPH.CENTER)
        run = doc.paragraphs[2].runs[0]
        self.assertTrue(run.bold and run.italic and run.underline)
        self.assertEqual(doc.paragraphs[-1].alignment, WD_ALIGN_PARAGRAPH.RIGHT)
        self.assertNotIn("Участник | ФИО", "\n".join(p.text for p in doc.paragraphs))

    def test_template_docx_keeps_the_markers_and_uses_the_template_language(self):
        from io import BytesIO
        from docx import Document
        from .document_docx import render_draft_docx
        source = example()
        source["metadata"]["language"] = "kk"
        result = Document(BytesIO(render_draft_docx(print_data(source, raw=True, language="en"))))
        self.assertEqual(result.tables[0].cell(1, 1).text, "{{patient.full_name}}")
        self.assertEqual([c.text for c in result.tables[1].rows[0].cells], ["Кезең", "Тістер", "Сипаттама"])
        self.assertEqual([c.text for c in result.tables[1].rows[1].cells], ["№", "FDI", "{{clinical.plan_steps}}"])
        self.assertEqual(result.sections[0].header.paragraphs[0].text, "Draft")


class PDFLayoutTests(TestCase):
    def test_expanded_table_header_flows_without_duplicating_or_dropping_steps(self):
        from io import BytesIO
        from pypdf import PdfReader
        from .document_pdf import render_draft_pdf

        for count in (48, 70):
            with self.subTest(steps=count):
                pages = PdfReader(BytesIO(render_draft_pdf(expanded_header(count)))).pages
                self.assertGreater(len(pages), 1)
                text = "\n".join(page.extract_text() for page in pages)
                for index in range(count):
                    self.assertEqual(text.count(f"Строка-{index:03}"), 1)
                self.assertEqual(text.count("Ответственный"), 1)

    def test_layout_fonts_cell_borders_and_single_substitution(self):
        from io import BytesIO
        from pypdf import PdfReader
        from .document_pdf import render_draft_pdf, render_signing_pdf

        body = render_draft_pdf(print_data())
        self.assertEqual(body, render_draft_pdf(print_data()))
        page = PdfReader(BytesIO(body)).pages[0]
        text = page.extract_text()
        for part in ("Черновик", "План", "Участник", "Арман Сериков", "16, 17", "Бақылау <b> & {{patient.full_name}}"):
            self.assertIn(part, text)
        self.assertNotIn("Участник | ФИО", text)
        self.assertNotIn("[FDI:", text)
        self.assertFalse(page.get("/Annots"))
        names = [str(v.get_object()["/BaseFont"]) for v in page["/Resources"]["/Font"].values()]
        self.assertTrue(any("NotoSans-BoldItalic" in name for name in names))
        self.assertTrue(any("NotoSans-Italic" in name for name in names))
        operations = page.get_contents().operations
        self.assertGreater(sum(op == b"l" for _, op in operations), 12)
        copy = PdfReader(BytesIO(render_signing_pdf(print_data()))).pages[0].extract_text()
        self.assertNotIn("Черновик", copy)
        self.assertIn("Описание", copy)
        self.assertNotIn("[FDI:", copy)

    def test_long_dynamic_table_and_very_tall_cells_continue_and_repeat_header(self):
        from io import BytesIO
        from pypdf import PdfReader
        from .document_pdf import render_draft_pdf
        values = context()
        steps = [{"teeth": [54], "description": f"Строка-{n:03} " + "мазмұны " * 15} for n in range(50)]
        steps[12]["description"] = "Строка-012 " + " ".join(f"Item-{i:03}" for i in range(416)) + " конец"
        values["clinical"]["plan_steps"] = steps
        pages = PdfReader(BytesIO(render_draft_pdf(print_data(data=values)))).pages
        self.assertGreater(len(pages), 3)
        text = "\n".join(page.extract_text() for page in pages)
        for page in pages:
            if "Строка-" in page.extract_text() or "Item-" in page.extract_text():
                self.assertIn("Описание", page.extract_text())
        for i in range(50):
            self.assertEqual(text.count(f"Строка-{i:03}"), 1)
        for i in range(416):
            self.assertEqual(text.count(f"Item-{i:03}"), 1)

    def test_empty_plan_is_a_table_without_sample_rows(self):
        from io import BytesIO
        from pypdf import PdfReader
        from .document_pdf import render_draft_pdf
        source = example()
        source["metadata"]["language"] = ""
        result = render_draft_pdf(print_data(source, context() | {"clinical": {}}, language="en"))
        text = PdfReader(BytesIO(result)).pages[0].extract_text()
        self.assertIn("Description", text)
        self.assertNotIn("Первый этап", text)
