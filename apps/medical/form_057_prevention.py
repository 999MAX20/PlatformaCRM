from django.db import transaction
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.core.domain_errors import InvalidTransition
from apps.scheduling.models import Appointment
from .audit import write_patient_audit
from .form_057_models import Form057PreventionLink
from .identity_crypto import MedicalDataUnavailable
from .models import MedicalEncounterRevision
from .role_access import assert_medical_branch_permission


def validate_prevention(value):
    if (not isinstance(value, dict) or not value
            or value.keys() - {"exam", "need", "completed_here", "completed_for"}
            or ("exam" in value and value["exam"] not in ("planned", "other"))
            or ("need" in value and (value.get("exam") != "planned"
                                    or value["need"] not in ("required", "not_required")))
            or ("completed_here" in value and (value["completed_here"] is not True
                                              or value.get("need") != "required"
                                              or "completed_for" in value))
            or ("completed_for" in value and (type(value["completed_for"]) is not int
                                             or not 1 <= value["completed_for"] <= 2**63 - 1))):
        raise ValidationError({"content": "Provide a valid planned examination or sanation outcome."})
    return dict(value)


def _link_values(encounter, content):
    data = content.get("form_057_prevention", {})
    source = encounter.pk if data.get("completed_here") else data.get("completed_for")
    return data.get("need") == "required", source


def _completed_exams(encounter):
    from .record_registry import _finalized_exams

    return _finalized_exams(encounter.business).filter(
        patient_id=encounter.patient_id, record_id=encounter.record_id, branch_id=encounter.branch_id,
        appointment__status=Appointment.Statuses.COMPLETED,
    )


def _sources(encounter):
    exams = _completed_exams(encounter).exclude(pk=encounter.pk).filter(ended_at__lte=encounter.started_at)
    return MedicalEncounterRevision.objects.filter(pk__in=exams.values("version_id"),
        form057preventionlink__needs_sanation=True).select_related("encounter")


def _other_completions(encounter):
    exams = _completed_exams(encounter).exclude(pk=encounter.pk)
    return Form057PreventionLink.objects.filter(version_id__in=exams.values("version_id"),
        completion_of_id__isnull=False)


def _read_source(actor, encounter, source):
    from .encounter_content import read_encounter_revision

    write_patient_audit(actor=actor, business=encounter.business, patient=encounter.patient,
        action="read", encounter_version=source)
    need, _ = _link_values(source.encounter, read_encounter_revision(source)["content"])
    if not need:
        raise MedicalDataUnavailable()


def _assert_available(encounter, actor, source_id):
    if source_id != encounter.pk:
        assert_medical_branch_permission(actor, encounter.business, "medical_records", "view", branch=encounter.branch)
        source = _sources(encounter).filter(encounter_id=source_id).first()
        if source is None:
            raise PermissionDenied()
        _read_source(actor, encounter, source)
    if _other_completions(encounter).filter(completion_of_id=source_id).exists():
        raise InvalidTransition("Sanation is already completed for this examination.")


def store_prevention_link(*, version, encounter, actor, content):
    needs_sanation, source_id = _link_values(encounter, content)
    if "completed_for" in content.get("form_057_prevention", {}) and source_id == encounter.pk:
        raise ValidationError({"content": "Use the current examination to record same-visit completion."})
    if source_id is not None:
        _assert_available(encounter, actor, source_id)
    if needs_sanation or source_id is not None:
        Form057PreventionLink.objects.create(version=version, needs_sanation=needs_sanation,
            completion_of_id=source_id)


def verify_prevention_link(*, version, content):
    need, source_id = _link_values(version.encounter, content)
    if not (need or source_id is not None):
        return
    actual = Form057PreventionLink.objects.filter(version=version).values_list(
        "needs_sanation", "completion_of_id").first()
    if actual != (need, source_id):
        raise MedicalDataUnavailable()


def check_prevention_completion(*, encounter, version, actor):
    link = Form057PreventionLink.objects.filter(version=version, completion_of_id__isnull=False).first()
    if link:
        _assert_available(encounter, actor, link.completion_of_id)


def report_source(*, actor, encounter, source_id):
    if source_id == encounter.pk:
        return None
    source = _sources(encounter).filter(encounter_id=source_id).first()
    if source is not None:
        _read_source(actor, encounter, source)
    return source


@transaction.atomic
def list_prevention_sources(*, actor, business_id, patient_id, encounter_id):
    from .encounter_services import primary_draft_context

    business, _, encounter, _ = primary_draft_context(actor=actor, business_id=business_id,
        patient_id=patient_id, encounter_id=encounter_id)
    if encounter.state != "draft":
        raise PermissionDenied()
    assert_medical_branch_permission(actor, business, "medical_records", "view", branch=encounter.branch)
    closed = _other_completions(encounter).values("completion_of_id")
    options = _sources(encounter).exclude(encounter_id__in=closed).order_by("-encounter__started_at", "-pk")
    result = []
    for source in options:
        _read_source(actor, encounter, source)
        result.append({"id": source.encounter_id, "started_at": source.encounter.started_at})
    return {"results": result, "timezone": business.timezone}
