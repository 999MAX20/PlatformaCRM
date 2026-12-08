from io import BytesIO

from pypdf import PdfReader, PdfWriter
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen.canvas import Canvas

from .document_pdf import BOLD, REGULAR, DocumentRenderUnavailable, _fonts


def validate_signature_strokes(value):
    if not isinstance(value, list) or not 1 <= len(value) <= 32:
        raise ValueError("Provide a drawn signature.")
    total = 0
    for stroke in value:
        if not isinstance(stroke, list) or not 2 <= len(stroke) <= 512:
            raise ValueError("Provide complete signature strokes.")
        total += len(stroke)
        if total > 512:
            raise ValueError("The signature has too many points.")
        if any(not isinstance(point, list) or len(point) != 2 or
                any(type(coordinate) is not int or not 0 <= coordinate <= 1000 for coordinate in point)
                for point in stroke):
            raise ValueError("Signature coordinates are out of bounds.")
        if all(point == stroke[0] for point in stroke):
            raise ValueError("Draw a signature rather than tapping the field.")
    return value


def append_graphic_signatures(body, signatures, language):
    """Append trusted vector strokes to a server-generated, verified PDF."""
    heading, notice, position_label = {
        "ru": ("Графические подписи", "Учебный режим", "Подпись"),
        "kk": ("Графикалық қолтаңбалар", "Оқу режимі", "Қолтаңба"),
        "en": ("Graphic signatures", "Test mode", "Signature"),
    }[language]
    try:
        _fonts()
        annex = BytesIO()
        canvas = Canvas(annex, pagesize=A4, invariant=1, pageCompression=1)
        canvas.setFont(BOLD, 16)
        canvas.drawString(56, 784, heading)
        canvas.setFont(REGULAR, 10)
        canvas.drawString(56, 764, notice)
        for index, (position, strokes) in enumerate(signatures):
            bottom = 630 - index * 128
            canvas.setFont(REGULAR, 10)
            canvas.drawString(56, bottom + 94, f"{position_label} {position}")
            canvas.setStrokeColorRGB(0.12, 0.22, 0.28)
            canvas.setLineCap(1)
            canvas.setLineJoin(1)
            canvas.setLineWidth(1.7)
            for stroke in strokes:
                path = canvas.beginPath()
                x, y = stroke[0]
                path.moveTo(58 + x * 0.24, bottom + (1000 - y) * 0.08)
                for x, y in stroke[1:]:
                    path.lineTo(58 + x * 0.24, bottom + (1000 - y) * 0.08)
                canvas.drawPath(path)
        canvas.save()
        writer = PdfWriter(clone_from=BytesIO(body))
        writer.add_page(PdfReader(annex).pages[0])
        output = BytesIO()
        writer.write(output)
        if output.getbuffer().nbytes > 10 * 1024 * 1024:
            raise ValueError
        return output.getvalue()
    except Exception:
        raise DocumentRenderUnavailable() from None
