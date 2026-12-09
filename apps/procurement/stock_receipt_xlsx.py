"""Read a normalized stock receipt workbook as the existing preview source."""

from datetime import datetime, time
from decimal import Decimal
from hashlib import sha256
from io import BytesIO

from rest_framework.exceptions import ValidationError

from apps.core.antivirus import ScanUnavailable, scan_stream
from apps.core.domain_errors import FileScanUnavailable
from apps.core.file_validation import validate_file_upload
from apps.core.xlsx_reader import open_xlsx_rows

from .stock_receipt_preview import FIELDS, MAX_BYTES, MAX_ROWS, PreviewSource


def _cell_text(cell, column, row):
    if cell.data_type in {"f", "e"}:
        raise ValidationError({"xlsx": f"Use values instead of formulas or Excel errors in row {row}."})
    value = cell.value
    if value is None:
        return ""
    if column in {0, 1, 4} and not isinstance(value, str):
        raise ValidationError({"xlsx": f"Keep row identifiers, SKUs and lot numbers as text in row {row}."})
    if isinstance(value, datetime) and value.time() == time.min:
        return value.date().isoformat()
    if type(value) in (int, float):
        return format(Decimal(str(value)), "f")
    return str(value).strip()


def _row_values(cells, row):
    values = [_cell_text(cell, column, row) for column, cell in enumerate(cells)]
    while values and not values[-1]:
        values.pop()
    return tuple(values)


def read_source(upload):
    if upload.size > MAX_BYTES:
        raise ValidationError({"xlsx": "The normalized XLSX exceeds 512 KiB."})
    validate_file_upload(upload, allowed_extensions=["xlsx"], allowed_content_types=[
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "application/vnd.ms-excel", "application/octet-stream",
    ])
    upload.seek(0)
    content = upload.read(MAX_BYTES + 1)
    if len(content) > MAX_BYTES:
        raise ValidationError({"xlsx": "The normalized XLSX exceeds 512 KiB."})
    try:
        scanned = scan_stream(BytesIO(content))
    except ScanUnavailable:
        raise FileScanUnavailable() from None
    if not scanned.clean:
        raise ValidationError({"xlsx": "File was blocked by the security check."})

    lines = []
    with open_xlsx_rows(content, cells=True, single_worksheet=True) as rows:
        if _row_values(next(rows, ()), 1) != FIELDS:
            raise ValidationError({"xlsx": "Use the normalized stock receipt header."})
        for number, cells in enumerate(rows, start=2):
            values = _row_values(cells, number)
            if not values:
                continue
            if len(lines) >= MAX_ROWS:
                raise ValidationError({"xlsx": "Use at most 2000 nonblank rows per file."})
            lines.append((number, values + ("",) * max(0, len(FIELDS) - len(values))))
    return PreviewSource(lines, sha256(content).hexdigest())
