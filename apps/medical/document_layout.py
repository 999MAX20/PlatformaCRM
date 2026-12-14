"""One literal, ordered document body for the appointment sheet, PDF and editable DOCX."""

from bisect import bisect_right
from dataclasses import dataclass

from .consents.catalog import WRITING_LINE
from .document_rendering import MAX_TEXT, _TOKEN, document_field_values, document_snapshot_context, plan_step_prefix
from .template_layout import MAX_HEADER, validate_template_layout


PLAN_HEADERS = {
    "ru": ["Этап", "Зубы", "Описание"],
    "kk": ["Кезең", "Тістер", "Сипаттама"],
    "en": ["Step", "Teeth", "Description"],
}
INK = "192420"
ACCENT = "00654F"
BORDER = "80998E"
SHADE = "EFF4F2"


@dataclass
class _Slot:
    start: int
    end: int
    runs: list[str]


def _apply_consent_answers(original, saved, fields):
    """Keep line breaks inside two original consent fields without inferring structure from free text."""
    if len(fields) != 2:
        return False
    scope, discussion = fields
    prefix, fixed, suffix = original[:scope.start], original[scope.end:discussion.start], original[discussion.end:]
    if not fixed or not saved.startswith(prefix) or not saved.endswith(suffix):
        return False
    body = saved[len(prefix):len(saved) - len(suffix)]
    first, separator, second = body.partition(fixed)
    if not separator or fixed in second or max(len(first), len(second)) > 2000:
        return False
    scope.runs[:] = [first]
    discussion.runs[:] = [second]
    return True


def _change(old, new):
    """Shortest replacement in one run of characters. No fuzzy or markup parsing."""
    left = 0
    while left < min(len(old), len(new)) and old[left] == new[left]:
        left += 1
    right = 0
    while right < min(len(old), len(new)) - left and old[-1 - right] == new[-1 - right]:
        right += 1
    return left, len(old) - right, new[left:len(new) - right]


class _Projection:
    """Record exact source offsets. Odd runs are substituted values, never evaluated again."""

    def __init__(self, values):
        self.values = values
        self.parts = []
        self.slots = []
        self.size = 0

    def append(self, text):
        self.size += len(text)
        if self.size > MAX_TEXT:
            raise OverflowError
        self.parts.append(text)

    def capture(self, source, *, literal=False):
        start = self.size
        pieces = [source] if literal else _TOKEN.split(source)
        for i, part in enumerate(pieces):
            if i % 2:
                part = ("{{" + part + "}}") if self.values is None else (self.values[part.strip()] or "")
                pieces[i] = part
            self.append(part)
        self.slots.append(_Slot(start, self.size, pieces))
        return pieces

    def row(self, cells):
        result = []
        for cell in cells:
            if result:
                self.append(" | ")
            result.append(self.capture(cell))
        return result

    def matches(self, saved, consent_fields):
        original = "".join(self.parts)
        if original == saved:
            return True
        # In the existing free-text correction form a clinician can edit a paragraph,
        # a cell or a step description. Only transfer edits wholly within known slots.
        # If a separator, step number or FDI list changed, the exact saved text wins.
        starts = [slot.start for slot in self.slots]
        changes = {}
        offset = 0
        before, after = original.split("\n"), saved.split("\n")
        if len(before) != len(after):
            if _apply_consent_answers(original, saved, consent_fields):
                return True
            before, after = [original], [saved]
        for old, new in zip(before, after):
            if old != new:
                start, end, insert = _change(old, new)
                start += offset
                end += offset
                index = bisect_right(starts, start) - 1
                if index < 0 or end > self.slots[index].end:
                    return False
                changes.setdefault(index, []).append((start, end, insert))
            offset += len(old) + 1
        for index, edits in changes.items():
            slot = self.slots[index]
            position, parts = slot.start, []
            for start, end, replacement in edits:
                parts.extend((original[position:start], replacement))
                position = end
            slot.runs[:] = ["".join(parts) + original[position:slot.end]]
        return True


def _plan(projection, steps):
    if projection.values is None:
        projection.append("{{clinical.plan_steps}}")
        return [[["№"], ["FDI"], ["", "{{clinical.plan_steps}}"]]]
    rows = []
    for index, step in enumerate(steps, start=1):
        if rows:
            projection.append("\n")
        projection.append(plan_step_prefix(index, step))
        teeth = ", ".join(str(tooth) for tooth in step.get("teeth", []))
        rows.append([[str(index)], [teeth or "—"], projection.capture(step["description"], literal=True)])
    return rows


def build_document_layout(layout, template_text, saved_text, *, language="", context=None, started_at=None):
    """The only source of structure is the authorized version. Never infer a table from pipes."""
    validate_template_layout(layout, template_text)
    values = None if context is None else document_field_values(context, started_at=started_at)
    projection = _Projection(values)
    blocks = []
    consent_fields = []
    try:
        for block in layout["blocks"]:
            if blocks:
                projection.append("\n\n")
            kind = block["kind"]
            if kind == "table":
                headers, rows = projection.row(block["headers"]), []
                for row in block["rows"]:
                    projection.append("\n")
                    rows.append(projection.row(row))
                blocks.append({"kind": kind, "headers": headers, "rows": rows})
            elif kind == "plan":
                rows = _plan(projection, context["clinical"].get("plan_steps", []) if context else [])
                plan = {"kind": kind, "rows": rows}
                if language:
                    plan["headers"] = [[label] for label in PLAN_HEADERS[language]]
                blocks.append(plan)
            else:
                item = {"kind": kind, "style": block.get("style") or
                        {"align": "left", "bold": False, "italic": False, "underline": False}}
                if kind == "section":
                    item["title"] = projection.capture(block["title"])
                    projection.append("\n")
                item["text"] = projection.capture(block["text"])
                if (kind == "section" and block["text"] == WRITING_LINE
                        and context is not None and "visit_fields" in context):
                    consent_fields.append(projection.slots[-1])
                blocks.append(item)
    except OverflowError:
        # A shorter hand-written correction can have a larger original source.
        return None
    if not projection.matches(saved_text, consent_fields):
        return None
    return {"language": language, "blocks": blocks}


def saved_document_layout(snapshot):
    if "template_layout" not in snapshot:
        return None
    from datetime import datetime
    return build_document_layout(snapshot["template_layout"], snapshot["template"]["text"], snapshot["document_text"],
        language=snapshot["template_language"], context=document_snapshot_context(snapshot),
        started_at=datetime.fromisoformat(snapshot["encounter_source"]["started_at"]))


def repeat_header(headers):
    """A field in a short heading can expand to a whole plan. Let that content flow once."""
    for runs in headers:
        text = "".join(runs)
        if "\n" in text or "\r" in text or len(text.expandtabs(4)) > MAX_HEADER:
            return False
    return True


def grid(block, language):
    if block["kind"] == "plan":
        headers = block.get("headers") or [[label] for label in PLAN_HEADERS[language]]
        return headers, block["rows"], (0.17, 0.24, 0.59)
    headers = block["headers"]
    return headers, block["rows"], (1 / len(headers),) * len(headers)
