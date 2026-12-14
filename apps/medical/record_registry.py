from django.db import transaction
from django.db.models import F, OuterRef, Q, Subquery
from rest_framework.exceptions import NotFound, PermissionDenied

from apps.branches.access import accessible_branches
from apps.businesses.models import Business
from .appointment_access import _assigned_appointments, appointment_service_scope
from .audit import write_patient_audit
from .encounter_filters import filter_encounters
from .form_058 import FORM_058_CODE
from .models import DentalMedicalRecord, MedicalDocumentArtifact, MedicalEncounter, MedicalEncounterRevision, MedicalRoleAssignment
from .owner_reads import can_read_medical_as_owner
from .participation_access import active_treatment_participations
from .record_numbering import numbering_available
from .role_access import assert_medical_role_permission


@transaction.atomic
def read_record_registry(*, actor, business_id, query="", state=None, date_from=None, date_to=None,
                         record_id=None, offset=0, limit=20):
    business = Business.objects.select_for_update().filter(pk=business_id).first()
    if business is None:
        raise NotFound()
    owner_read = can_read_medical_as_owner(actor, business)
    records = DentalMedicalRecord.objects.filter(
        business=business, patient__business=business, patient__client__business=business,
    )
    participations = None
    if not owner_read:
        context = assert_medical_role_permission(actor, business, "medical_records", "view")
        if context.kind not in (MedicalRoleAssignment.Kinds.DOCTOR, MedicalRoleAssignment.Kinds.HEAD):
            raise PermissionDenied()
        branches = accessible_branches(actor, business, active_only=True)
        if not context.all_branches:
            branches = branches.filter(pk__in=context.branch_ids)
        appointments = _assigned_appointments(business=business, user_id=actor.pk).filter(branch__in=branches)
        participations = active_treatment_participations(actor=actor, business=business).filter(branch__in=branches)
        records = records.filter(Q(patient__client_id__in=appointments.values("client_id")) |
                                 Q(patient_id__in=participations.values("patient_id")))
    if record_id is not None:
        record = records.select_related("patient").filter(pk=record_id).first()
        if record is None:
            raise NotFound()
        write_patient_audit(actor=actor, business=business, patient=record.patient, action="read", record=record)
        exams = _finalized_exams(business).filter(record=record, patient_id=record.patient_id)
        exams = filter_encounters(exams, date_from=date_from, date_to=date_to)
        page = list(exams.order_by("-started_at", "-pk").values(
            "id", "appointment_id", "version_id", "started_at", "clinician", "branch_name", "branch_id",
        )[offset:offset + limit + 1])
        _include_form_058_versions(actor, business, record, participations, page[:limit])
        return _page(page, offset, limit)

    if query:
        records = records.filter(Q(number__icontains=query) | Q(patient__client__full_name__icontains=query))
    if state:
        records = records.filter(state=state)
    if date_from or date_to:
        exams = filter_encounters(_finalized_exams(business), date_from=date_from, date_to=date_to)
        records = records.filter(pk__in=exams.values("record_id"))
    numbered = numbering_available()
    if numbered:
        records = records.select_related("reservation")
    page = list(records.select_related("patient__client").order_by("-opened_at", "-pk")[offset:offset + limit + 1])
    rows = []
    for record in page[:limit]:
        write_patient_audit(actor=actor, business=business, patient=record.patient, action="read", record=record)
        row = {"id": record.pk, "number": record.number, "state": record.state,
               "opened_at": record.opened_at, "patient_name": record.patient.client.full_name}
        reservation = getattr(record, "reservation", None) if numbered else None
        if (reservation and reservation.business_id == business.pk and
                reservation.patient_id == record.patient_id):
            row["reservation"] = {"number": reservation.number, "reserved_at": reservation.reserved_at}
        rows.append(row)
    return {"results": rows, "next_offset": offset + limit if len(page) > limit else None}


def _include_form_058_versions(actor, business, record, participations, exams):
    try:
        assert_medical_role_permission(actor, business, "medical_documents", "view")
    except PermissionDenied:
        return
    access = {} if participations is None else dict(participations.filter(patient=record.patient).order_by("-pk").values_list("branch_id", "pk"))
    exams_by_id = {exam["id"]: exam for exam in exams if participations is None or exam["branch_id"] in access}
    if not exams_by_id:
        return
    artifacts = MedicalDocumentArtifact.objects.filter(
        version__document__business=business, version__document__encounter_id__in=exams_by_id,
        version__document__template_code=FORM_058_CODE, version__source_version__encounter_id=F("version__document__encounter_id"),
        format="pdf", language="ru", rendition="draft",
    ).order_by("-version__revision").values(
        "version_id", "version__revision", "version__document__encounter_id",
    )
    for item in artifacts:
        exam = exams_by_id[item["version__document__encounter_id"]]
        exam.setdefault("form_058_versions", []).append({
            "version_id": item["version_id"], "revision": item["version__revision"],
            "patient_id": record.patient_id,
            **({"appointment_id": exam["appointment_id"]} if participations is None
               else {"participation_id": access[exam["branch_id"]]}),
        })


def _finalized_exams(business):
    current = MedicalEncounterRevision.objects.filter(encounter_id=OuterRef("pk"), revision=OuterRef("revision"))
    return MedicalEncounter.objects.filter(
        appointment_service_scope(business.pk, "appointment__"),
        business=business, state=MedicalEncounter.States.FINALIZED,
        record__business=business, patient_id=F("record__patient_id"),
        branch__business=business, primary_clinician__business=business,
        appointment__business=business, appointment__client_id=F("patient__client_id"),
        appointment__branch_id=F("branch_id"),
    ).annotate(version_id=Subquery(current.values("pk")[:1]),
               clinician=F("primary_clinician__user__full_name"), branch_name=F("branch__name")
    ).filter(version_id__isnull=False)


def _page(rows, offset, limit):
    return {"results": rows[:limit], "next_offset": offset + limit if len(rows) > limit else None}
