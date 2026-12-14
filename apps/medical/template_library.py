"""Versioned starting content for editable clinic drafts, never issued patient documents."""

from django.db import transaction
from rest_framework.exceptions import ValidationError

from .consents.catalog import CONSENTS, EDITIONS, consent_entry


LANGUAGES = tuple(EDITIONS)
LIBRARY_REVISION = 2
CLINIC = ("clinic.name", "branch.name")
PATIENT = ("patient.full_name", "patient.date_of_birth")
CLINICAL = (*CLINIC, *PATIENT, "doctor.full_name", "encounter.date")
STRUCTURES = {
    "care_refusal": ("consent", CLINICAL, ("offer", "declined", "consequences", "clarification", "participants")),
    "history_adult": ("questionnaire", (*CLINIC, *PATIENT),
                      ("reason", "history", "reactions", "medications", "health", "comments")),
    "history_child": ("questionnaire", (*CLINIC, *PATIENT),
                      ("representative", "authority", "reason", "experience", "reactions", "medications", "health", "support")),
    "care_plan": ("clinical", (*CLINICAL, "clinical.diagnosis", "clinical.plan_steps"),
                  ("purpose", "alternatives", "estimate", "followup")),
    "aftercare": ("clinical", (*CLINICAL, "clinical.procedures", "clinical.recommendations"), ("followup", "contact")),
    "visit_extract": ("clinical", (*CLINICAL, "record.number", "clinical.complaints", "clinical.examination",
                                    "clinical.diagnosis", "clinical.procedures", "clinical.recommendations"),
                      ("recipient", "release")),
    "paid_care": ("contract", ("clinic.legal_name", "clinic.tax_id", "clinic.license", "clinic.address", *PATIENT),
                  ("customer", "contract", "scope", "terms", "settlement", "participants")),
    "service_act": ("contract", ("clinic.legal_name", "clinic.tax_id", "patient.full_name", "encounter.date"),
                    ("customer", "contract", "services", "cost", "received", "balance", "remarks", "participants")),
}
# References are never accepted as the basis of a free-text draft.
# 057/u is a period report. It stays in clinic reports and is never a template.
REFERENCES = ("invasive_consent", "dental_form_058")
# Preserve this manifest when a new edition replaces the live structures.
SOURCE_EDITIONS = {
    1: (frozenset((*CONSENTS, *STRUCTURES)), LANGUAGES),
    2: (frozenset(CONSENTS), LANGUAGES),
}


def _revision(code):
    return LIBRARY_REVISION if code in CONSENTS else 1


def catalog_context(actor, business_id):
    from .template_services import _context
    return _context(actor, business_id, "view")


@transaction.atomic
def catalog_workspace_access(*, actor, business_id):
    from .template_services import _workspace_permissions

    business, context = catalog_context(actor, business_id)
    return _workspace_permissions(actor, business, context)


@transaction.atomic
def list_template_library(*, actor, business_id, language="ru"):
    catalog_context(actor, business_id)
    if language not in LANGUAGES:
        raise ValidationError({"language": "Select a supported library language."})
    entries = [{"code": code, "group": "consent", "revision": _revision(code), **consent_entry(code, language)}
               for code in CONSENTS]
    entries.extend({"code": code, "group": group, "revision": _revision(code), "fields": fields, "sections": sections}
                   for code, (group, fields, sections) in STRUCTURES.items())
    entries.extend({"code": code, "group": "system", "revision": _revision(code), "fields": (), "sections": ()}
                   for code in REFERENCES)
    return {"revision": LIBRARY_REVISION, "language": language, "languages": LANGUAGES, "results": entries}


def validate_library_source(value, *, historical=False):
    """New drafts use the live edition. Existing lineages keep their original identifiers."""
    if (not isinstance(value, dict) or set(value) != {"code", "revision", "language"}
            or type(value["revision"]) is not int or value["revision"] not in SOURCE_EDITIONS
            or not isinstance(value["code"], str) or value["code"] not in SOURCE_EDITIONS[value["revision"]][0]
            or (not historical and value["revision"] != _revision(value["code"]))
            or value["language"] not in SOURCE_EDITIONS[value["revision"]][1]):
        raise ValidationError({"library_source": "Select a supported editable library template and language."})
    return dict(value)
