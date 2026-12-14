"""Versioned editable dentistry consents. The clinical decision always belongs to the visit."""

from . import en, kk, ru

EDITIONS = {"ru": ru, "kk": kk, "en": en}
CONSENTS = tuple(f"{key}_consent" for key in (
    "caries", "general", "hygiene", "surgery", "implantation", "orthodontics",
    "prosthetics", "endodontics", "periodontics", "whitening", "medication",
))
# These two sections remain writable on the individual document, even when the
# template was approved. Decision, signature and representative lines stay blank.
WRITING_LINE = "________________________________"


def _section(title, text):
    return {"kind": "section", "title": title, "text": text}


def consent_layout(code, language):
    edition = EDITIONS[language]
    profile = edition.PROFILES[code.removesuffix("_consent")]
    blocks = [{"kind": "text", "text": edition.HEADER}]
    # A diagnosis/treatment plan cannot be assumed at the first consultation.
    if code != "general_consent":
        blocks.append(_section(*edition.CONTEXT))
    blocks.append(_section(profile.scope, WRITING_LINE))
    blocks.extend(_section(title, content) for title, content in zip(edition.HEADINGS, profile[1:], strict=True))
    blocks.extend((_section(edition.DISCUSSION, WRITING_LINE), _section(*edition.CHOICE), _section(*edition.DECISION)))
    return {"schema": 1, "blocks": blocks}


def consent_entry(code, language):
    from ..document_rendering import template_fields

    layout = consent_layout(code, language)
    blocks = layout["blocks"]
    return {
        "layout": layout,
        "fields": sorted(template_fields("\n".join(block["text"] for block in blocks))),
        "sections": [block["title"] for block in blocks if block["kind"] == "section"],
    }
