from zoneinfo import ZoneInfo

from django.db import transaction
from django.db.models import Q
from rest_framework.exceptions import NotFound, PermissionDenied

from apps.businesses.access import Actions, Resources, assert_can
from apps.businesses.models import Business
from apps.core.audit import write_actor_audit_log
from apps.core.models import AuditLog
from apps.scheduling.models import Appointment

from .appointment_access import assert_appointment_medical_basis
from .audit import write_patient_audit
from .clinical_identity import assert_verified_clinical_identity
from .document_artifact_services import DocumentPDFUnavailable
from .document_pdf import DraftPrintData, DocumentRenderUnavailable, render_draft_pdf, render_print_copy
from .encounter_content import read_encounter_revision
from .identity_crypto import MedicalDataUnavailable
from .models import DentalMedicalRecord, MedicalEncounter, MedicalEncounterRevision, PatientProfile
from .participation_access import active_treatment_participations, assert_treatment_medical_basis
from .role_access import assert_medical_branch_permission


TITLES = {
    "ru": ("Карта пациента", "Первичный осмотр", "Номер медкарты", "Карта открыта", "Пациент", "Филиал", "Врач",
           "Дата осмотра", "Редакция", "Не заполнено", "Печатная копия данных PlatformaCRM"),
    "kk": ("Пациент картасы", "Алғашқы қарап-тексеру", "Карта нөмірі", "Карта ашылған күн", "Пациент", "Филиал",
           "Дәрігер", "Қарап-тексеру күні", "Нұсқа", "Толтырылмаған", "PlatformaCRM деректерінің баспа көшірмесі"),
    "en": ("Patient chart", "Initial examination", "Chart number", "Chart opened", "Patient", "Branch",
           "Clinician", "Exam date", "Revision", "Not recorded", "PlatformaCRM printable copy"),
}
SECTIONS = {
    "complaints": ("Жалобы", "Шағымдар", "Complaints"),
    "anamnesis": ("Анамнез", "Анамнез", "History"),
    "allergies": ("Аллергии", "Аллергиялар", "Allergies"),
    "examination": ("Осмотр", "Қарап-тексеру", "Examination"),
    "diagnosis": ("Диагноз", "Диагноз", "Diagnosis"),
    "plan": ("План", "Жоспар", "Plan"),
}


@transaction.atomic
def render_booking_clinical_printable(*, actor, business_id, appointment_id, kind, language):
    business = Business.objects.select_for_update().filter(pk=business_id, business_type="dentistry").first()
    if business is None:
        raise PermissionDenied()
    appointment = Appointment.objects.select_related("branch").filter(
        pk=appointment_id, business=business, branch__business=business,
        client__business=business, client__is_archived=False, is_archived=False,
    ).first()
    if appointment is None:
        raise PermissionDenied()
    branch = appointment.branch
    assert_medical_branch_permission(actor, business, "medical_records", "view", branch=branch)
    assert_medical_branch_permission(actor, business, "medical_documents", "view", branch=branch)
    role = assert_medical_branch_permission(actor, business, "medical_documents", "export", branch=branch)
    if role.kind not in ("doctor", "head"):
        raise PermissionDenied()
    patient = PatientProfile.objects.select_for_update().select_related("client").filter(
        business=business, client_id=appointment.client_id).first()
    if patient is None:
        raise NotFound("There is no medical chart for this appointment.")
    assert_can(actor, business, Resources.CLIENTS, Actions.VIEW, obj=patient.client)
    participation_id = active_treatment_participations(actor=actor, business=business).filter(
        patient=patient, branch=branch, member_id=role.member_id).order_by("pk").values_list("pk", flat=True).first()
    if participation_id is not None:
        assert_treatment_medical_basis(actor=actor, business=business, patient_id=patient.pk,
            participation_id=participation_id, resource="medical_documents", action="export")
    elif role.kind != "head":
        assert_appointment_medical_basis(actor=actor, business=business, patient_id=patient.pk,
            appointment_id=appointment.pk, resource="medical_documents", action="export")
    assert_verified_clinical_identity(patient)
    record = DentalMedicalRecord.objects.filter(business=business, patient=patient, state="active").first()
    if record is None:
        raise NotFound("There is no active medical chart for this patient.")
    zone = ZoneInfo(business.timezone)
    chart, exam, number, opened, person, location, doctor, date, revision, empty, notice = TITLES[language]
    clinic = (business.name, f"{location}: {branch.name}")
    identity = (f"{person}: {patient.client.full_name}", f"{number}: {record.number}")
    try:
        if kind == "chart":
            write_patient_audit(actor=actor, business=business, patient=patient, action="read", record=record)
            write_actor_audit_log(actor=actor, action=AuditLog.Actions.DOWNLOAD, business=business, instance=record,
                                  metadata={"kind": "export", "document_type": "patient_chart"})
            body = f"{opened}: {record.opened_at.astimezone(zone).date().isoformat()}\n\n{notice}"
            return render_print_copy(DraftPrintData(chart, body, clinic, identity, record.opened_at, language))

        allowed = Q(appointment=appointment)
        if participation_id is not None or role.kind == "head":
            allowed |= Q(state="finalized", appointment__status=Appointment.Statuses.COMPLETED,
                         started_at__lte=appointment.start_at)
        initial = MedicalEncounter.objects.select_related("primary_clinician__user").filter(
            allowed, business=business, patient=patient, record=record, branch=branch,
            appointment__business=business, appointment__client_id=patient.client_id,
            appointment__branch=branch, appointment__booking_first_visit=True, appointment__is_archived=False,
        ).order_by("started_at", "pk").first()
        if initial is None:
            raise NotFound("No initial examination was recorded for this patient in this branch.")
        initial.clean()
        source = MedicalEncounterRevision.objects.filter(encounter=initial, revision=initial.revision).first()
        if source is None:
            raise MedicalDataUnavailable()
        write_patient_audit(actor=actor, business=business, patient=patient, action="read", encounter_version=source)
        write_actor_audit_log(actor=actor, action=AuditLog.Actions.DOWNLOAD, business=business, instance=source,
                              metadata={"kind": "export", "document_type": "initial_exam"})
        content = read_encounter_revision(source)["content"]
        index = ("ru", "kk", "en").index(language)
        identity += (f"{date}: {initial.started_at.astimezone(zone).isoformat(sep=' ', timespec='minutes')}",
                     f"{doctor}: {initial.primary_clinician.user.full_name}", f"{revision}: {source.revision}")
        body = "\n\n".join([notice, *(f"{labels[index]}\n{content.get(key) or content.get('not_applicable', {}).get(key) or empty}"
                                     for key, labels in SECTIONS.items())])
        data = DraftPrintData(exam, body, clinic, identity, source.created_at, language)
        return render_draft_pdf(data) if initial.state == "draft" else render_print_copy(data)
    except DocumentRenderUnavailable:
        raise DocumentPDFUnavailable() from None
