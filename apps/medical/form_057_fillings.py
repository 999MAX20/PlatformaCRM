from collections import Counter, defaultdict

from rest_framework.exceptions import PermissionDenied

from apps.businesses.access import Actions, Resources, can
from .audit import write_patient_audit
from .encounter_content import read_encounter_revision
from .form_057_categories import FILLING_GRAPHS
from .models import MedicalEncounterRevision
from .participation_access import active_treatment_participations
from .role_access import assert_medical_role_permission


def _rows(counts):
    return [{"graph": graph, "permanent": None if graph == 13 else counts[graph, "permanent"],
             "primary": None if graph == 13 else counts[graph, "primary"],
             "total": counts[graph, "permanent"] + counts[graph, "primary"]}
            for graph in FILLING_GRAPHS.values()]


def _source_scope(actor, business):
    try:
        context = assert_medical_role_permission(actor, business, "medical_records", "view")
    except PermissionDenied:
        return set(), set()
    visits = set(active_treatment_participations(actor=actor, business=business).values_list("patient_id", "branch_id"))
    branches = None if context.all_branches else set(business.branches.filter(
        medical_assignments__pk=context.assignment_id).values_list("pk", flat=True))
    return visits, branches


def report_versions(actor, business, exams):
    versions = MedicalEncounterRevision.objects.filter(pk__in=exams.values("version_id")).select_related(
        "encounter__patient", "encounter__appointment__client").order_by("encounter__started_at", "pk")
    for version in versions.iterator(chunk_size=100):
        encounter = version.encounter
        write_patient_audit(actor=actor, business=business, patient=encounter.patient,
                            action="read", encounter_version=version)
        yield version, read_encounter_revision(version)["content"]


def calculate_fillings(*, actor, business, versions, business_tz, include_sources):
    totals, daily, classified, sources = Counter(), defaultdict(Counter), [], []
    visits, branches = _source_scope(actor, business) if include_sources else (set(), set())
    for version, content in versions:
        encounter = version.encounter
        counts = Counter()
        for item in content.get("procedure_items", ()):
            graph = FILLING_GRAPHS.get(item.get("filling_indication"))
            if graph is None:
                continue
            for tooth in item["teeth"]:
                counts[graph, "primary" if tooth >= 50 else "permanent"] += 1
        if not counts:
            continue
        day = encounter.started_at.astimezone(business_tz).date()
        daily[day].update(counts)
        totals.update(counts)
        classified.append(version.pk)
        if (not encounter.appointment.is_archived and (encounter.patient_id, encounter.branch_id) in visits
                and (branches is None or encounter.branch_id in branches)
                and can(actor, business, Resources.APPOINTMENTS, Actions.VIEW, obj=encounter.appointment).allowed
                and can(actor, business, Resources.CLIENTS, Actions.VIEW, obj=encounter.appointment.client).allowed):
            sources.append({"date": day, "appointment_id": encounter.appointment_id,
                            "version_id": version.pk, "count": counts.total()})
    if not totals:
        return None, [], []
    return {"days": [{"date": day, "counts": _rows(counts)} for day, counts in sorted(daily.items())],
            "totals": _rows(totals)}, classified, sources
