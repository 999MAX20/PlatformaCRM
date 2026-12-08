import re
from collections import Counter

from django.conf import settings
from django.db.models import Q
from rest_framework.exceptions import ValidationError

from apps.clients.identity import normalize_phone
from apps.core.import_export import CLIENT_FIELD_ALIASES, guess_mapping
from apps.core.import_workspace.uploads import parse_upload
from apps.outreach.workspace import contact_queryset


def preview_contact_import(business, actor, upload):
    sheets = parse_upload(upload)
    total = sum(len(rows) for _, rows in sheets)
    if total > settings.IMPORT_MAX_ROWS:
        raise ValidationError({"file": "Import file has too many rows."})

    entries = []
    for sheet, rows in sheets:
        mapping = guess_mapping(rows[0], {
            "full_name": [*CLIENT_FIELD_ALIASES["full_name"], "аты-жөні", "пациент"],
            "phone": [*CLIENT_FIELD_ALIASES["phone"], "телефон нөмірі", "phone number", "номер телефона"],
        })
        phone_column = mapping.get("phone")
        if not phone_column:
            raise ValidationError({"file": "Each worksheet needs a phone column."})
        name_column = mapping.get("full_name", "")
        for row_number, row in enumerate(rows, start=1):
            raw_phone = row.get(phone_column, "")
            number = normalize_phone(raw_phone) if re.fullmatch(r"\+?[0-9\s().-]+", raw_phone) else ""
            entries.append((sheet, row_number, row.get(name_column, "")[:255], number))

    phones = {number for _, _, _, number in entries if 8 <= len(number) <= 15}
    variants = phones | {f"8{number[1:]}" for number in phones if len(number) == 11 and number.startswith("7")}
    variants |= {f"+{number}" for number in variants}
    clients, _ = contact_queryset(business, actor)
    matches = Counter()
    candidates = clients.filter(Q(normalized_phone__in=phones) | Q(whatsapp_id__in=variants))
    for phone, whatsapp in candidates.values_list("normalized_phone", "whatsapp_id"):
        matches.update({phone, normalize_phone(whatsapp)} & phones)

    counts = Counter()
    seen = set()
    checked = []
    for sheet, row_number, name, number in entries:
        valid = number in phones
        duplicate = valid and number in seen
        if valid:
            seen.add(number)
        if not valid:
            status = "invalid_number"
        elif duplicate:
            status = "duplicate_file"
        elif matches[number] > 1:
            status = "multiple_matches"
        else:
            status = "existing" if matches[number] else "new"
        counts[status] += 1
        checked.append({"sheet": sheet, "row": row_number, "name": name, "phone_tail": number[-4:] if valid else "",
                        "status": status, "matches": matches[number]})
    checked.sort(key=lambda row: row["status"] == "new")
    return {"total": total, "counts": dict(counts), "rows": checked[:settings.IMPORT_PREVIEW_ROWS]}
