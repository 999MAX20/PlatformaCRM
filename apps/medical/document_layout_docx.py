"""Native editable Word blocks. All cell values are literal strings from the saved version."""

from docx.enum.table import WD_TABLE_ALIGNMENT, WD_CELL_VERTICAL_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Mm, Pt, RGBColor

from .document_layout import ACCENT, BORDER, INK, SHADE, grid, repeat_header


ALIGNMENT = {"left": WD_ALIGN_PARAGRAPH.LEFT, "center": WD_ALIGN_PARAGRAPH.CENTER,
             "right": WD_ALIGN_PARAGRAPH.RIGHT}


def _element(parent, name, *, before=(), **attributes):
    child = OxmlElement("w:" + name)
    for key, value in attributes.items():
        child.set(qn("w:" + key), str(value))
    if before:
        parent.insert_element_before(child, *before)
    else:
        parent.append(child)
    return child


def paragraph(target, pieces, *, style=None, heading=False, cell=False, size=10.5, leading=15.5,
              color=INK, after=9):
    style = style or {}
    target.alignment = ALIGNMENT[style.get("align", "left")]
    spacing = target.paragraph_format
    spacing.space_before = Pt(0)
    spacing.space_after = Pt(0 if cell else after)
    # Use the same baseline distances as the PDF rather than the host's font-dependent multiplier.
    spacing.line_spacing = Pt(leading)
    if heading and not cell:
        spacing.keep_with_next = True
    if cell:
        spacing.widow_control = False
    for i, value in enumerate(pieces):
        if not value:
            continue
        run = target.add_run(value.replace("\r\n", "\n").replace("\r", "\n"))
        run.font.name = "Noto Sans"
        run.font.size = Pt(size)
        run.font.color.rgb = RGBColor.from_string(ACCENT if i % 2 else color)
        run.bold = heading or style.get("bold", False)
        run.italic = style.get("italic", False)
        run.underline = style.get("underline", False)


def _table(document, block, language):
    headers, rows, ratios = grid(block, language)
    table = document.add_table(rows=0, cols=len(headers))
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = False
    props = table._tbl.tblPr
    borders = _element(props, "tblBorders", before=("w:tblLayout", "w:tblLook"))
    for side in ("top", "left", "bottom", "right", "insideH", "insideV"):
        _element(borders, side, val="single", sz=5, color=BORDER)
    margins = _element(props, "tblCellMar", before=("w:tblLook",))
    for side in ("top", "left", "bottom", "right"):
        _element(margins, side, w=110, type="dxa")
    widths = [Mm(170 * ratio) for ratio in ratios]
    repeat = repeat_header(headers)
    for column, width in zip(table.columns, widths):
        column.width = width
    for index, cells in enumerate([headers, *rows]):
        row = table.add_row()
        if index == 0 and repeat:
            props = row._tr.get_or_add_trPr()
            _element(props, "cantSplit")
            _element(props, "tblHeader")
        for cell, width, pieces in zip(row.cells, widths, cells, strict=True):
            cell.width = width
            if index == 0:
                _element(cell._tc.get_or_add_tcPr(), "shd", val="clear", fill=SHADE)
                # A multiline field must be able to start on the current page.
                cell.paragraphs[0].paragraph_format.keep_with_next = repeat
            cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.TOP
            paragraph(cell.paragraphs[0], pieces, heading=index == 0, cell=True, size=10, leading=14)


def append_layout(document, layout, language):
    language = layout["language"] or language
    for index, block in enumerate(layout["blocks"]):
        if block["kind"] in ("table", "plan"):
            _table(document, block, language)
            if index + 1 < len(layout["blocks"]):
                # A paragraph prevents Word from merging consecutive, unrelated grids.
                gap = document.add_paragraph().paragraph_format
                gap.space_before = gap.space_after = Pt(0)
                gap.line_spacing = Pt(10)
        else:
            if block["kind"] == "section":
                paragraph(document.add_paragraph(), block["title"], style=block["style"], heading=True, after=2)
            if block["text"] != [""] or block["kind"] == "text":
                paragraph(document.add_paragraph(), block["text"], style=block["style"])
