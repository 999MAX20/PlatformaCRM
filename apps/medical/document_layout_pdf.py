"""Flowing A4 body for a saved, structured clinical document."""

from functools import lru_cache

from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_LEFT, TA_RIGHT
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import LongTable, Paragraph, Spacer, TableStyle

from .document_layout import ACCENT, BORDER, INK, SHADE, grid, repeat_header
from .document_pdf import BOLD, FONT_LOCK, FONT_ROOT, REGULAR, _literal


ALIGNMENT = {"left": TA_LEFT, "center": TA_CENTER, "right": TA_RIGHT}


@lru_cache(maxsize=4)
def _font(bold, italic):
    name = BOLD if bold else REGULAR
    if italic:
        name += "Italic"
        filename = "NotoSans-BoldItalic.ttf" if bold else "NotoSans-Italic.ttf"
        with FONT_LOCK:
            if name not in pdfmetrics.getRegisteredFontNames():
                pdfmetrics.registerFont(TTFont(name, str(FONT_ROOT / filename)))
    return name, frozenset(pdfmetrics.getFont(name).face.charToGlyph)


def _paragraph(pieces, *, style=None, heading=False, cell=False):
    style = style or {}
    font, supported = _font(heading or style.get("bold", False), style.get("italic", False))
    markup = []
    for i, part in enumerate(pieces):
        if any(ord(c) not in supported and c not in "\r\n\t" for c in part):
            raise ValueError
        # Only these renderer-owned tags are interpreted by ReportLab.
        literal = _literal(part).replace("  ", "&#160; ")
        markup.append(f'<font color="#{ACCENT}">{literal}</font>' if i % 2 and part else literal)
    body = "".join(markup)
    if style.get("underline") and body:
        body = f"<u>{body}</u>"
    config = ParagraphStyle("Layout", fontName=font, fontSize=10 if cell else 10.5,
        textColor=colors.HexColor("#" + INK), leading=14 if cell else 15.5,
        alignment=ALIGNMENT[style.get("align", "left")], splitLongWords=True,
        allowWidows=1 if cell else 0, allowOrphans=1 if cell else 0,
        keepWithNext=heading and not cell, spaceAfter=0 if cell else 2 if heading else 9)
    return Paragraph(body, config)


def _table(block, language):
    headers, cells, ratios = grid(block, language)
    rows = [[_paragraph(pieces, cell=True, heading=True) for pieces in headers]]
    rows.extend([_paragraph(pieces, cell=True) for pieces in row] for row in cells)
    style = TableStyle([
        ("GRID", (0, 0), (-1, -1), 0.55, colors.HexColor("#" + BORDER)),
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#" + SHADE)),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        *((side + "PADDING", (0, 0), (-1, -1), 5.5) for side in ("LEFT", "RIGHT", "TOP", "BOTTOM")),
    ])
    return LongTable(rows, colWidths=[170 * mm * ratio for ratio in ratios], repeatRows=int(repeat_header(headers)),
        splitByRow=1, splitInRow=1, hAlign="LEFT", style=style, spaceAfter=10)


def layout_story(layout, language):
    language = layout["language"] or language
    for block in layout["blocks"]:
        if block["kind"] in ("table", "plan"):
            yield _table(block, language)
            continue
        if block["kind"] == "section":
            yield _paragraph(block["title"], style=block["style"], heading=True)
        if any(block["text"]):
            yield _paragraph(block["text"], style=block["style"])
        elif block["kind"] == "text":
            yield Spacer(1, 9)
