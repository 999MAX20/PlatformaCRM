import json
from uuid import UUID

from django.core.exceptions import ValidationError as ModelValidationError
from django.db import transaction
from rest_framework.exceptions import ValidationError

from apps.businesses.models import Business
from apps.core.domain_errors import InvalidTransition
from apps.services.models import Service
from .form_057_categories import FILLING_GRAPHS
from .form_057_prevention import store_prevention_link, validate_prevention, verify_prevention_link
from .form_057_courses import CONTENT_KEY as COURSE_KEY, store_course_events, validate_courses, verify_course_events
from .form_057_orthodontics import (
    CONTENT_KEY as ORTHODONTIC_KEY, INSTALLATION_KEY, validate_installation, validate_orthodontics,
)
from .form_057_surgery import validate_surgery
from .form_057_prosthetics import (
    CONTENT_KEY as PROSTHETIC_KEY, PLACEMENT_KEY, validate_placement, validate_prosthetics,
)
from .form_058_child_exam import CONTENT_KEY as CHILD_EXAM_KEY, validate_child_exam
from .identity_crypto import MedicalDataUnavailable, decrypt_medical_value, encrypt_medical_value
from .models import DentalToothHistory, MedicalEncounter, MedicalEncounterRevision, FDI_TOOTH_NUMBERS


COMPLETION_CLINICAL_FIELDS = ("complaints", "anamnesis", "allergies", "contraindications", "examination", "diagnosis", "procedures", "plan", "epicrisis")
CLINICAL_FIELDS = (*COMPLETION_CLINICAL_FIELDS, "concomitant_conditions", "bite", "oral_tissues",
                   "investigation_results", "recommendations")
CLINICAL_TEXT_FIELDS = frozenset(CLINICAL_FIELDS)
CLINICAL_TEXT_LIMIT = 32768
PROCEDURE_ITEM_FIELDS = frozenset(("id", "service_name", "teeth", "description", "duration_minutes"))
PROCEDURE_SURFACE_FIELDS = frozenset(("history_id", "tooth", "surface"))
FORM_057_VISIT_CHOICES = {"kind": ("primary", "repeat"), "benefit": ("other_group", "no_other_group")}


def _validate_procedure_surface_links(item):
    links = item["surface_observations"]
    if not isinstance(links, list):
        raise ValidationError({"content": "Provide a list of treatment surface observations."})
    locations = set()
    for link in links:
        if (not isinstance(link, dict) or link.keys() != PROCEDURE_SURFACE_FIELDS
                or type(link["history_id"]) is not int or not 1 <= link["history_id"] <= 2**63 - 1
                or type(link["tooth"]) is not int or link["tooth"] not in item["teeth"]
                or not isinstance(link["surface"], str) or not 1 <= len(link["surface"]) <= 32):
            raise ValidationError({"content": "Select a saved surface observation for a tooth in the treatment."})
        location = (link["tooth"], link["surface"])
        if location in locations:
            raise ValidationError({"content": "Select one observation per treatment tooth and surface."})
        locations.add(location)


def _check_procedure_surface_sources(encounter, items):
    links = {(row["history_id"], row["tooth"], row["surface"])
             for item in items for row in item.get("surface_observations", ())}
    if not links:
        return
    sources = DentalToothHistory.objects.filter(pk__in={row[0] for row in links}, encounter=encounter,
        tooth_state__business_id=encounter.business_id, tooth_state__patient_id=encounter.patient_id)
    if set(sources.values_list("pk", "tooth_state__tooth", "tooth_state__surface")) != links:
        raise ValidationError({"content": "The selected tooth surface observation is not available for this examination."})


def clinical_field_status(content, field):
    if content.get(field, "").strip():
        return "filled"
    if field == "procedures" and content.get("procedure_items"):
        return "filled"
    if field == "plan" and any(
            step["description"].strip() or step.get("visit_step")
            for step in content.get("plan_steps", [])):
        return "filled"
    if content.get("not_applicable", {}).get(field, "").strip():
        return "not_applicable"
    return "missing"


def validate_clinical_draft(content):
    if not isinstance(content, dict) or set(content) - (CLINICAL_TEXT_FIELDS | {
            "not_applicable", "plan_steps", "procedure_items", "form_057_visit", "form_057_prevention",
            COURSE_KEY, ORTHODONTIC_KEY, PROSTHETIC_KEY, CHILD_EXAM_KEY}):
        raise ValidationError({"content": "Provide supported clinical fields."})
    values = {key: value for key, value in content.items() if key in CLINICAL_TEXT_FIELDS}
    if any(not isinstance(value, str) or len(value) > CLINICAL_TEXT_LIMIT for value in values.values()):
        raise ValidationError({"content": "Each clinical field must be text of at most 32768 characters."})
    if CHILD_EXAM_KEY in content:
        values[CHILD_EXAM_KEY] = validate_child_exam(content[CHILD_EXAM_KEY])
    if "form_057_prevention" in content:
        values["form_057_prevention"] = validate_prevention(content["form_057_prevention"])
    if COURSE_KEY in content:
        values[COURSE_KEY] = validate_courses(content[COURSE_KEY])
    if ORTHODONTIC_KEY in content:
        values[ORTHODONTIC_KEY] = validate_orthodontics(content[ORTHODONTIC_KEY])
    if PROSTHETIC_KEY in content:
        values[PROSTHETIC_KEY] = validate_prosthetics(content[PROSTHETIC_KEY])
    if "form_057_visit" in content:
        visit = content["form_057_visit"]
        if (not isinstance(visit, dict) or not visit or visit.keys() - FORM_057_VISIT_CHOICES.keys()
                or any(value not in FORM_057_VISIT_CHOICES[key] for key, value in visit.items())):
            raise ValidationError({"content": "Provide a supported 057 visit classification."})
        values["form_057_visit"] = dict(visit)
    if "not_applicable" in content:
        reasons = content["not_applicable"]
        if (not isinstance(reasons, dict) or set(reasons) - CLINICAL_TEXT_FIELDS or
                any(not isinstance(reason, str) or not reason.strip() or len(reason) > 2000
                    or bool(values.get(field, "").strip()) for field, reason in reasons.items())):
            raise ValidationError({"content": "A non-applicable section needs a reason of at most 2000 characters and no clinical text."})
        values["not_applicable"] = dict(reasons)
    if "plan_steps" in content:
        steps = content["plan_steps"]
        if not isinstance(steps, list) or len(steps) > 100:
            raise ValidationError({"content": "Provide at most 100 clinical plan steps."})
        seen = set()
        for step in steps:
            if (not isinstance(step, dict) or not {"id", "description"} <= set(step)
                    or set(step) - {"id", "description", "visit_step", "teeth"}
                    or not isinstance(step["id"], str) or not isinstance(step["description"], str)
                    or len(step["description"]) > 4000):
                raise ValidationError({"content": "Provide a step identifier and description of at most 4000 characters."})
            try:
                canonical = str(UUID(step["id"]))
            except ValueError:
                raise ValidationError({"content": "Provide a valid step identifier."}) from None
            if canonical != step["id"] or canonical in seen:
                raise ValidationError({"content": "Step identifiers must be canonical and unique."})
            seen.add(canonical)
            if "teeth" in step:
                teeth = step["teeth"]
                if (not isinstance(teeth, list) or len(teeth) > len(FDI_TOOTH_NUMBERS)
                        or any(type(tooth) is not int or tooth not in FDI_TOOTH_NUMBERS for tooth in teeth)
                        or len(teeth) != len(set(teeth))):
                    raise ValidationError({"content": "Select unique permanent or primary FDI tooth numbers."})
            if "visit_step" in step:
                link = step["visit_step"]
                if (not isinstance(link, dict) or set(link) != {"id", "plan_id", "position", "service_name"}
                        or any(type(link[key]) is not int or link[key] <= 0 for key in ("id", "plan_id", "position"))
                        or not isinstance(link["service_name"], str) or len(link["service_name"]) > 255):
                    raise ValidationError({"content": "Provide a valid visit step snapshot."})
        if steps and "plan" in values.get("not_applicable", {}):
            raise ValidationError({"content": "A non-applicable plan cannot contain steps."})
        values["plan_steps"] = [dict(step) for step in steps]
    if "procedure_items" in content:
        items = content["procedure_items"]
        if not isinstance(items, list) or len(items) > 100:
            raise ValidationError({"content": "Provide at most 100 performed treatment items."})
        seen = set()
        removed_teeth = set()
        placed_teeth = set()
        post_teeth = set()
        for item in items:
            if (not isinstance(item, dict) or not PROCEDURE_ITEM_FIELDS <= item.keys()
                    or item.keys() - PROCEDURE_ITEM_FIELDS - {
                        "service_id", "filling_indication", "filling_catalog_version_id", "surgery", "surface_observations", INSTALLATION_KEY, PLACEMENT_KEY}
                    or not isinstance(item["id"], str)
                    or not isinstance(item["service_name"], str) or not item["service_name"].strip() or len(item["service_name"]) > 255
                    or not isinstance(item["description"], str) or len(item["description"]) > 4000
                    or type(item["duration_minutes"]) is not int or not 1 <= item["duration_minutes"] <= 1440
                    or not isinstance(item["teeth"], list) or len(item["teeth"]) > len(FDI_TOOTH_NUMBERS)
                    or any(type(tooth) is not int or tooth not in FDI_TOOTH_NUMBERS for tooth in item["teeth"])
                    or len(item["teeth"]) != len(set(item["teeth"]))):
                raise ValidationError({"content": "Provide a treatment name, FDI teeth, description and duration from 1 to 1440 minutes."})
            if "surface_observations" in item:
                _validate_procedure_surface_links(item)
            if "service_id" in item and (type(item["service_id"]) is not int or not 1 <= item["service_id"] <= 2**63 - 1):
                raise ValidationError({"content": "Provide a valid treatment service identifier."})
            if "filling_indication" in item and (not isinstance(item["filling_indication"], str)
                    or item["filling_indication"] not in FILLING_GRAPHS or not item["teeth"]):
                raise ValidationError({"content": "Select a supported filling indication and at least one FDI tooth."})
            if "filling_catalog_version_id" in item and ("service_id" not in item or "filling_indication" not in item
                    or type(item["filling_catalog_version_id"]) is not int
                    or not 1 <= item["filling_catalog_version_id"] <= 2**63 - 1):
                raise ValidationError({"content": "Provide a valid catalogue version for this filling."})
            if "surgery" in item:
                validate_surgery(item, removed_teeth)
            if INSTALLATION_KEY in item:
                validate_installation(item, orthodontic_visit=ORTHODONTIC_KEY in values)
            if PLACEMENT_KEY in item:
                validate_placement(item, prosthetic_visit=PROSTHETIC_KEY in values,
                    placed_teeth=placed_teeth, post_teeth=post_teeth)
            try:
                canonical = str(UUID(item["id"]))
            except ValueError:
                raise ValidationError({"content": "Provide a valid treatment identifier."}) from None
            if canonical != item["id"] or canonical in seen:
                raise ValidationError({"content": "Treatment identifiers must be canonical and unique."})
            seen.add(canonical)
        if items and "procedures" in values.get("not_applicable", {}):
            raise ValidationError({"content": "A non-applicable procedures section cannot contain treatment items."})
        values["procedure_items"] = [{**item, "teeth": list(item["teeth"]),
                                      **({"surface_observations": [dict(link) for link in item["surface_observations"]]} if "surface_observations" in item else {}),
                                      **({"surgery": dict(item["surgery"])} if "surgery" in item else {}),
                                      **({INSTALLATION_KEY: dict(item[INSTALLATION_KEY])} if INSTALLATION_KEY in item else {}),
                                      **({PLACEMENT_KEY: dict(item[PLACEMENT_KEY])} if PLACEMENT_KEY in item else {})}
                                     for item in items]
    return values


def _metadata(version, encounter):
    return {"schema": 1, "business_id": encounter.business_id, "encounter_id": encounter.pk,
        "patient_id": encounter.patient_id, "record_id": encounter.record_id,
        "appointment_id": encounter.appointment_id, "branch_id": encounter.branch_id,
        "primary_clinician_id": encounter.primary_clinician_id, "version_id": version.pk,
        "revision": version.revision, "author_id": version.author_id,
        "created_at": version.created_at.isoformat()}


@transaction.atomic
def append_encounter_revision(*, encounter, author, content, reason=""):
    """Internal storage step; the caller must authorize and audit in its outer transaction."""
    content = validate_clinical_draft(content)
    if not isinstance(reason, str) or len(reason) > 2000:
        raise ValidationError({"reason": "Provide a reason of at most 2000 characters."})
    Business.objects.select_for_update().get(pk=encounter.business_id)
    current = MedicalEncounter.objects.select_for_update().get(pk=encounter.pk, business_id=encounter.business_id)
    if current.revision != encounter.revision:
        raise InvalidTransition("The encounter changed; reload its current revision.")
    current.clean()
    _check_procedure_surface_sources(current, content.get("procedure_items", ()))
    service_ids = {item["service_id"] for item in content.get("procedure_items", ()) if "service_id" in item}
    if service_ids and Service.objects.filter(business_id=current.business_id, pk__in=service_ids).count() != len(service_ids):
        raise ValidationError({"content": "Select treatment services from this clinic."})
    _pin_catalog_versions(current, author, content.get("procedure_items", ()))
    from .clinical_plan_links import validate_plan_links_for_write, store_plan_links
    validate_plan_links_for_write(encounter=current, actor=author, content=content)
    staging = encrypt_medical_value("{}", business_id=current.business_id,
        subject_id=current.pk, purpose="encounter_staging")
    version = MedicalEncounterRevision.objects.create(encounter=current, revision=current.revision,
        author=author, content_encrypted=staging)
    payload = {**_metadata(version, current), "content": content}
    version.content_encrypted = encrypt_medical_value(json.dumps(payload, ensure_ascii=False, sort_keys=True),
        business_id=current.business_id, subject_id=version.pk, purpose="encounter_content")
    version.reason_encrypted = encrypt_medical_value(reason, business_id=current.business_id,
        subject_id=version.pk, purpose="encounter_reason")
    version.save(update_fields=["content_encrypted", "reason_encrypted"])
    store_prevention_link(version=version, encounter=current, actor=author, content=content)
    store_course_events(version=version, encounter=current, actor=author, content=content)
    store_plan_links(version=version, content=content)
    from .clinical_plan_teeth import store_plan_teeth
    store_plan_teeth(version=version, content=content)
    return version


def _pin_catalog_versions(encounter, actor, items):
    from .audit import write_patient_audit
    from .form_057_catalog import latest_categories, pin_filling_categories

    classified = [item for item in items if "service_id" in item and "filling_indication" in item]
    if not classified:
        return
    categories = latest_categories(encounter.business_id, {item["service_id"] for item in classified})
    previous_items = {}
    if categories or any("filling_catalog_version_id" in item for item in classified):
        previous = MedicalEncounterRevision.objects.filter(encounter=encounter, revision=encounter.revision - 1).first()
        if previous:
            write_patient_audit(actor=actor, business=encounter.business, patient=encounter.patient,
                                action="read", encounter_version=previous)
            previous_items = {item["id"]: item for item in read_encounter_revision(previous)["content"].get("procedure_items", ())}
    pin_filling_categories(classified, categories, previous_items)


def read_encounter_revision(version):
    """Internal decryptor; callers must establish access and a durable read audit first."""
    try:
        current = MedicalEncounterRevision.objects.select_related("encounter").get(pk=version.pk)
        encounter = current.encounter
        if current.revision > encounter.revision:
            raise ValueError
        encounter.clean()
        data = json.loads(decrypt_medical_value(current.content_encrypted,
            business_id=encounter.business_id, subject_id=current.pk, purpose="encounter_content"))
        expected = _metadata(current, encounter)
        if not isinstance(data, dict) or set(data) != set(expected) | {"content"}:
            raise ValueError
        if any(type(data[key]) is not type(value) or data[key] != value for key, value in expected.items()):
            raise ValueError
        content = validate_clinical_draft(data["content"])
        verify_prevention_link(version=current, content=content)
        verify_course_events(version=current, content=content)
        from .clinical_plan_links import verify_plan_links
        verify_plan_links(version=current, content=content)
        from .clinical_plan_teeth import verify_plan_teeth
        verify_plan_teeth(version=current, content=content)
        reason = decrypt_medical_value(current.reason_encrypted, business_id=encounter.business_id,
            subject_id=current.pk, purpose="encounter_reason")
        if len(reason) > 2000:
            raise ValueError
        return {"content": content, "reason": reason}
    except (MedicalEncounterRevision.DoesNotExist, ModelValidationError, ValidationError, ValueError, TypeError, KeyError):
        raise MedicalDataUnavailable() from None
