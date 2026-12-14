import re
from zoneinfo import ZoneInfo

from rest_framework.exceptions import ValidationError

from .document_content import BUSINESS_FIELDS, BRANCH_FIELDS
from .document_identity import capture_document_identity
from .document_visit_fields import VISIT_FIELDS, age_on_date, capture_visit_fields, format_procedures
from .credential_snapshot import capture_document_credentials
from .encounter_content import CLINICAL_FIELDS, read_encounter_revision
from .identity_crypto import medical_request_digest


DOCUMENT_FIELDS = (
    "patient.full_name", "patient.date_of_birth", "patient.sex", "patient.address", "patient.iin",
    "clinic.name", "clinic.legal_name", "clinic.tax_id", "clinic.address", "clinic.phone",
    "branch.name", "branch.address", "branch.city", "branch.phone", "doctor.full_name",
    "record.number", "encounter.date", "encounter.time", *[f"clinical.{field}" for field in CLINICAL_FIELDS],
    *[f"clinical.{field}_not_applicable_reason" for field in CLINICAL_FIELDS],
    "clinic.license", "doctor.specialty", "doctor.position", "doctor.qualification",
    "clinical.plan_steps", "patient.age", "encounter.started_local", "clinical.care_plan",
    "clinical.procedure_items", *VISIT_FIELDS,
)
_TOKEN = re.compile(r"\{\{([^{}]{1,128})\}\}")
_LEGACY_CLINICAL_FIELDS = {field: f"clinical.{field}" for field in ("complaints", "examination", "diagnosis", "plan")}
MAX_TEXT = 131072


def template_fields(text):
    return {match.group(1).strip() for match in _TOKEN.finditer(text)}


def extend_visit_context(context, *, actor, business, encounter, text):
    fields = template_fields(text)
    if (fields.intersection(VISIT_FIELDS) or
            ("clinical.procedures" in fields and context["clinical"].get("procedure_items"))):
        context["visit_fields"] = capture_visit_fields(
            actor=actor, business=business, encounter=encounter, identity=context["patient_identity"], fields=fields)
    return context


def document_source_context(*, business, encounter, source, actor=None, template_text=""):
    """Internal current data; caller must authorize the patient, encounter and template."""
    context = {**capture_document_identity(encounter=encounter, source=source, business=business),
        "medical_credentials": capture_document_credentials(business_id=business.pk, member_id=encounter.primary_clinician_id),
        "business": {field: getattr(business, field) for field in BUSINESS_FIELDS},
        "branch": {field: getattr(encounter.branch, field) for field in BRANCH_FIELDS},
        "doctor": {"member_id": encounter.primary_clinician_id,
                   "name": encounter.primary_clinician.user.full_name},
        "clinical": read_encounter_revision(source)["content"]}
    return extend_visit_context(context, actor=actor, business=business, encounter=encounter, text=template_text)


def document_source_digest(*, context, business_id, encounter_id, template_version_id, actor_id):
    return medical_request_digest({"source": context, "encounter_id": encounter_id,
        "template_version_id": template_version_id, "actor_id": actor_id}, business_id=business_id)


def document_snapshot_context(snapshot):
    return {key: snapshot[key] for key in ("patient_identity", "encounter_source", "business", "branch", "clinical")} | {
        **({"visit_fields": snapshot["visit_fields"]} if "visit_fields" in snapshot else {}),
        "doctor": {"member_id": snapshot["performed_by"]["member_id"], "name": snapshot["performed_by"]["name"]},
        "medical_credentials": snapshot.get("medical_credentials", {"clinic": None, "clinician": None})}


def plan_step_prefix(index, step):
    return f"{index}. " + (f"[FDI: {', '.join(str(tooth) for tooth in step['teeth'])}] " if step.get("teeth") else "")


def _care_plan(clinical):
    note = clinical.get("plan", "").strip()
    lines = []
    for index, step in enumerate(clinical.get("plan_steps", []), start=1):
        description = step["description"].strip()
        service = step.get("visit_step", {}).get("service_name", "").strip()
        detail = " — ".join(dict.fromkeys(item for item in (service, description) if item))
        if detail:
            lines.append(plan_step_prefix(index, step) + detail)
    return "\n".join(dict.fromkeys(item for item in (note, "\n".join(lines)) if item))


def document_field_values(context, *, started_at):
    patient = context["patient_identity"]
    demographics = patient["demographics"]
    local = started_at.astimezone(ZoneInfo(context["encounter_source"]["timezone"]))
    credentials = context.get("medical_credentials", {})
    clinic = (credentials.get("clinic") or {}).get("content", {})
    clinician = (credentials.get("clinician") or {}).get("content", {})
    values = {"patient.full_name": patient["full_name"], "patient.iin": patient["iin"],
        **{f"patient.{field}": demographics.get(field) for field in ("date_of_birth", "sex", "address")},
        **{f"clinic.{field}": context["business"][field] for field in ("name", "legal_name", "tax_id", "address", "phone")},
        **{f"branch.{field}": context["branch"][field] for field in ("name", "address", "city", "phone")},
        "doctor.full_name": context["doctor"]["name"], "record.number": context["encounter_source"]["record_number"],
        "clinic.license": clinic.get("license"),
        **{f"doctor.{field}": clinician.get(field) for field in ("specialty", "position", "qualification")},
        "encounter.date": local.date().isoformat(), "encounter.time": local.timetz().isoformat(),
        **{f"clinical.{field}": context["clinical"].get(field) for field in CLINICAL_FIELDS},
        **{f"clinical.{field}_not_applicable_reason": context["clinical"].get("not_applicable", {}).get(field)
           for field in CLINICAL_FIELDS}}
    values["clinical.plan_steps"] = "\n".join(
        plan_step_prefix(index, step) + step["description"]
        for index, step in enumerate(context["clinical"].get("plan_steps", []), start=1)
    )
    values["patient.age"] = age_on_date(demographics.get("date_of_birth"), local.date())
    values["encounter.started_local"] = local.strftime("%d.%m.%Y %H:%M")
    values["clinical.care_plan"] = _care_plan(context["clinical"])
    items = format_procedures(context["clinical"])
    values["clinical.procedure_items"] = items
    # Old snapshots must keep both their original projection and their original readiness.
    if "visit_fields" in context and not (values["clinical.procedures"] or "").strip():
        values["clinical.procedures"] = items
    for field in VISIT_FIELDS:
        values[field] = context.get("visit_fields", {}).get(field)
    return values


def render_document_text(template_text, context, *, started_at, legacy_clinical_fields=False):
    if not isinstance(template_text, str) or len(template_text) > MAX_TEXT:
        raise ValidationError({"template": "Provide template text of at most 131072 characters."})
    values = document_field_values(context, started_at=started_at)
    parts, missing, unknown = [], set(), set()
    length, offset = 0, 0

    def append(value):
        nonlocal length
        length += len(value)
        if length > MAX_TEXT:
            raise ValidationError({"document_text": "The rendered document exceeds 131072 characters."})
        parts.append(value)

    for match in _TOKEN.finditer(template_text):
        append(template_text[offset:match.start()])
        field = match.group(1).strip()
        if legacy_clinical_fields:
            field = _LEGACY_CLINICAL_FIELDS.get(field, field)
        if field not in values:
            unknown.add(field)
            append(match.group())
        else:
            value = values[field]
            if value in (None, ""):
                missing.add(field)
            append(value or "")
        offset = match.end()
    append(template_text[offset:])
    return {"document_text": "".join(parts), "missing_fields": sorted(missing), "unknown_fields": sorted(unknown)}


def render_approved_document(approved, context, *, started_at, legacy_clinical_fields=False):
    text = approved["template"]["text"]
    result = render_document_text(text, context, started_at=started_at, legacy_clinical_fields=legacy_clinical_fields)
    if "layout" in approved:
        from .document_layout import build_document_layout
        result["document_layout"] = build_document_layout(approved["layout"], text, result["document_text"],
            language=approved.get("metadata", {}).get("language", ""), context=context, started_at=started_at)
    return result
