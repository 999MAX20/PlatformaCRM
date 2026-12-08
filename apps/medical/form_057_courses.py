from collections import Counter, defaultdict

from django.db import transaction
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.core.domain_errors import InvalidTransition
from apps.scheduling.models import Appointment
from .audit import write_patient_audit
from .form_057_models import Form057CourseEvent
from .identity_crypto import MedicalDataUnavailable
from .role_access import assert_medical_branch_permission


COURSE_GRAPHS = {
    "catarrhal_gingivitis": (21, "Катаральный гингивит"),
    "hypertrophic_gingivitis": (22, "Гипертрофический гингивит"),
    "ulcerative_gingivitis": (23, "Язвенный гингивит"),
    "mild_periodontitis": (24, "Пародонтит лёгкой степени"),
    "moderate_periodontitis": (25, "Пародонтит средней степени"),
    "severe_periodontitis": (26, "Пародонтит тяжёлой степени"),
    "periodontosis": (27, "Пародонтоз"),
    "mucosal_disease": (28, "Заболевания слизистой оболочки"),
}
COMPLETION_STATES = ("completed", "completed_here")
LINKED_STATES = ("continued", "completed")
EVENT_FIELDS = {
    "started": {"category"},
    "continued": {"category", "source_id"},
    "completed": {"category", "source_id", "outcome"},
    "completed_here": {"category", "outcome"},
}
CONTENT_KEY = "form_057_courses"
MAX_EVENTS = 16


def validate_courses(value):
    invalid = ValidationError({"content": "Provide a valid course category, event, and completion outcome."})
    if not isinstance(value, list) or len(value) > MAX_EVENTS:
        raise invalid
    result = []
    references = set()
    new_categories = set()
    for event in value:
        if not isinstance(event, dict):
            raise invalid
        state = event.get("state")
        category = event.get("category")
        if (not isinstance(state, str) or state not in EVENT_FIELDS or
                event.keys() != {"state", *EVENT_FIELDS[state]} or
                not isinstance(category, str) or category not in COURSE_GRAPHS):
            raise invalid
        normalized = dict(event)
        if state in LINKED_STATES:
            source = event["source_id"]
            if type(source) is not int or not 1 <= source < 2**53 or source in references:
                raise invalid
            references.add(source)
        elif category in new_categories:
            raise invalid
        else:
            new_categories.add(category)
        if state in COMPLETION_STATES:
            outcome = event["outcome"]
            if not isinstance(outcome, str) or not outcome.strip() or len(outcome) > 500:
                raise invalid
            normalized["outcome"] = outcome.strip()
        result.append(normalized)
    return result


def _prior_events(encounter):
    from .record_registry import _finalized_exams

    prior = _finalized_exams(encounter.business).exclude(pk=encounter.pk).filter(
        patient_id=encounter.patient_id, record_id=encounter.record_id,
        branch_id=encounter.branch_id, primary_clinician_id=encounter.primary_clinician_id,
        appointment__status=Appointment.Statuses.COMPLETED,
    )
    return Form057CourseEvent.objects.filter(version_id__in=prior.values("version_id"))


def _open_sources(encounter, prior):
    closed = prior.filter(state="completed").values("source_id")
    return prior.filter(state="started", version__encounter__ended_at__lte=encounter.started_at
                        ).exclude(pk__in=closed).select_related("version__encounter")


def _source_category(*, actor, encounter, source):
    from .encounter_content import read_encounter_revision

    write_patient_audit(actor=actor, business=encounter.business, patient=encounter.patient,
                        action="read", encounter_version=source.version)
    events = read_encounter_revision(source.version)["content"].get(CONTENT_KEY, [])
    if source.position >= len(events) or events[source.position]["state"] != "started":
        raise MedicalDataUnavailable()
    return events[source.position]["category"]


def _check_sources(*, encounter, actor, events):
    linked = {event["source_id"]: event["category"] for event in events if event["state"] in LINKED_STATES}
    if not linked:
        return
    assert_medical_branch_permission(actor, encounter.business, "medical_records", "view", branch=encounter.branch)
    prior = _prior_events(encounter)
    sources = {source.pk: source for source in _open_sources(encounter, prior).filter(pk__in=linked)}
    if len(sources) != len(linked):
        if prior.filter(state="started", pk__in=set(linked) - sources.keys(),
                        version__encounter__ended_at__lte=encounter.started_at).exists():
            raise InvalidTransition("The treatment course is already completed.")
        raise PermissionDenied()
    for source_id, category in linked.items():
        if _source_category(actor=actor, encounter=encounter, source=sources[source_id]) != category:
            raise ValidationError({"content": "The course category must match its starting examination."})
    closing = [event["source_id"] for event in events if event["state"] == "completed"]
    if closing and prior.filter(state="continued", source_id__in=closing,
                               version__encounter__started_at__gt=encounter.started_at).exists():
        raise InvalidTransition("Complete the course on or after its latest continuation visit.")


def store_course_events(*, version, encounter, actor, content):
    events = content.get(CONTENT_KEY, [])
    _check_sources(encounter=encounter, actor=actor, events=events)
    Form057CourseEvent.objects.bulk_create([
        Form057CourseEvent(version=version, position=position, state=event["state"], source_id=event.get("source_id"))
        for position, event in enumerate(events)
    ])


def verify_course_events(*, version, content):
    events = content.get(CONTENT_KEY, [])
    if not events:
        return
    actual = list(Form057CourseEvent.objects.filter(version=version).order_by("position").values_list(
        "position", "state", "source_id"))
    if actual != [(position, event["state"], event.get("source_id")) for position, event in enumerate(events)]:
        raise MedicalDataUnavailable()


def check_course_completion(*, encounter, version, actor):
    # The caller holds the Business lock. A competing draft can save the same
    # proposed closure, but only its first valid finalization can commit.
    if Form057CourseEvent.objects.filter(version=version, source__isnull=False).exists():
        from .encounter_content import read_encounter_revision

        events = read_encounter_revision(version)["content"][CONTENT_KEY]
        _check_sources(encounter=encounter, actor=actor, events=events)


@transaction.atomic
def list_course_sources(*, actor, business_id, patient_id, encounter_id):
    from .encounter_services import primary_draft_context

    business, _, encounter, _ = primary_draft_context(actor=actor, business_id=business_id,
        patient_id=patient_id, encounter_id=encounter_id)
    if encounter.state != "draft" or encounter.record.state != "active":
        raise PermissionDenied()
    assert_medical_branch_permission(actor, business, "medical_records", "view", branch=encounter.branch)
    options = _open_sources(encounter, _prior_events(encounter)).order_by("-version__encounter__started_at", "-pk")
    return {"results": [{
        "id": source.pk,
        "started_at": source.version.encounter.started_at,
        "category": _source_category(actor=actor, encounter=encounter, source=source),
    } for source in options], "timezone": business.timezone}


class CourseStatistics:
    def __init__(self, business_tz):
        self.business_tz = business_tz
        self.days = defaultdict(Counter)
        self.versions = []

    def collect(self, versions):
        for version, content in versions:
            completed = [event for event in content.get(CONTENT_KEY, []) if event["state"] in COMPLETION_STATES]
            if completed:
                self.versions.append(version.pk)
                day = version.encounter.started_at.astimezone(self.business_tz).date()
                self.days[day].update(event["category"] for event in completed)
            yield version, content

    def report(self):
        if not self.days:
            return None
        totals = Counter()
        for counts in self.days.values():
            totals.update(counts)
        return {
            "days": [{"date": day, "counts": self._counts(counts)} for day, counts in sorted(self.days.items())],
            "totals": self._counts(totals),
        }

    @staticmethod
    def _counts(counts):
        return [{"graph": graph, "category": category, "total": counts[category]}
                for category, (graph, _) in COURSE_GRAPHS.items()]
