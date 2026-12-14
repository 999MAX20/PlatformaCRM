"""Non-executable visual template blocks and their legacy plain-text representation."""

import re

from rest_framework.exceptions import ValidationError

from .document_rendering import DOCUMENT_FIELDS, MAX_TEXT

MAX_BLOCKS = 64
MAX_ROWS = 40
MAX_COLUMNS = 6
MAX_CELLS = 600
MAX_CELL = 2048
MAX_HEADER = 128
_FIELDS = frozenset(DOCUMENT_FIELDS)
_MARKER = re.compile(r"\{\{([^{}]{1,128})\}\}|\{\{|\}\}")
_INVALID_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff]")


def _invalid():
    # Do not include authored text, user-entered markers or table cells in errors.
    raise ValidationError({"layout": "Check the template structure, table sizes and available fields."})


def _string(value, limit=MAX_TEXT, *, single_line=False):
    if (not isinstance(value, str) or len(value) > limit or _INVALID_CONTROL.search(value)
            or (single_line and ("\n" in value or "\r" in value))):
        _invalid()
    for match in _MARKER.finditer(value):
        if match[1] is None or match[1].strip() not in _FIELDS:
            _invalid()
    return value


def _paragraph(block):
    keys = {"kind", "text"}
    if "style" in block:
        keys.add("style")
        style = block["style"]
        if (not isinstance(style, dict) or set(style) != {"bold", "italic", "underline", "align"}
                or any(type(style[k]) is not bool for k in ("bold", "italic", "underline"))
                or style["align"] not in ("left", "center", "right")):
            _invalid()
    if block["kind"] == "section":
        keys.add("title")
    if set(block) != keys:
        _invalid()
    text = _string(block["text"])
    if "title" in block:
        title = _string(block["title"], 255, single_line=True)
        if not title.strip():
            _invalid()
        return title + "\n" + text
    return text


def _table(block):
    if set(block) != {"kind", "headers", "rows"}:
        _invalid()
    headers, rows = block["headers"], block["rows"]
    if (not isinstance(headers, list) or not 1 <= len(headers) <= MAX_COLUMNS
            or not isinstance(rows, list) or not 1 <= len(rows) <= MAX_ROWS):
        _invalid()
    for item in headers:
        if not _string(item, MAX_HEADER, single_line=True).strip():
            _invalid()
    lines = [" | ".join(headers)]
    for row in rows:
        if not isinstance(row, list) or len(row) != len(headers):
            _invalid()
        lines.append(" | ".join(_string(cell, MAX_CELL) for cell in row))
    return "\n".join(lines), len(headers) * (1 + len(rows))


def validate_template_layout(layout, text):
    """Validate both forms on write and decrypt. Never parse layout from legacy clinical text."""
    if (not isinstance(layout, dict) or set(layout) != {"schema", "blocks"}
            or type(layout["schema"]) is not int or layout["schema"] != 1
            or not isinstance(layout["blocks"], list) or not 1 <= len(layout["blocks"]) <= MAX_BLOCKS):
        _invalid()
    parts = []
    size = cells = 0
    for block in layout["blocks"]:
        if not isinstance(block, dict):
            _invalid()
        if block.get("kind") in ("text", "section"):
            part = _paragraph(block)
        elif block.get("kind") == "table":
            part, count = _table(block)
            cells += count
        elif block == {"kind": "plan"}:
            # The existing renderer resolves this from the selected encrypted encounter revision.
            part = "{{clinical.plan_steps}}"
        else:
            _invalid()
        size += len(part) + (2 if parts else 0)
        if size > MAX_TEXT or cells > MAX_CELLS:
            _invalid()
        parts.append(part)
    if "\n\n".join(parts) != text or not text.strip():
        _invalid()
    return layout
