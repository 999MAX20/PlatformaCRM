import hashlib
import json
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from django.db import transaction
from django.db.models import Count, Exists, F, OuterRef
from django.db.models.functions import TruncDate
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.branches.access import accessible_branches
from apps.businesses.models import Business, BusinessMember
from apps.scheduling.models import Appointment
from .audit import write_patient_audit
from .form_057_fillings import calculate_fillings, report_versions
from .form_057_prevention_report import PreventionStatistics
from .form_057_courses import CourseStatistics
from .form_057_orthodontics import OrthodonticStatistics
from .form_057_prosthetics import ProstheticStatistics
from .form_057_surgery import SurgeryStatistics
from .form_057_visits import VisitStatistics, child_at_visit
from .identity_crypto import MedicalDataUnavailable, MedicalKeyUnavailable
from .models import MedicalActualVisit, MedicalAuditEvent, MedicalRoleAssignment, PatientProfile
from .patient_selectors import patient_demographics
from .record_registry import _finalized_exams
from .role_access import assert_medical_role_permission


FORM_057_LAYOUT_REVISION = 5


def _report_scope(actor, business_id):
    business = Business.objects.filter(pk=business_id).first()
    context = assert_medical_role_permission(actor, business, "medical_documents", "view")
    if context.kind not in (MedicalRoleAssignment.Kinds.DOCTOR, MedicalRoleAssignment.Kinds.HEAD):
        raise PermissionDenied()
    branches = accessible_branches(actor, business, active_only=True)
    if not context.all_branches:
        branches = branches.filter(medical_assignments__pk=context.assignment_id)
    return business, context, branches


def _report_doctors(business, context, branches):
    members = BusinessMember.objects.filter(business=business)
    if context.kind != MedicalRoleAssignment.Kinds.HEAD or context.scope != "business":
        return members.filter(pk=context.member_id)
    clinicians = _finalized_exams(business).filter(branch__in=branches).values("primary_clinician_id")
    return members.filter(pk__in=clinicians) | members.filter(pk=context.member_id)


def form_057_options(*, actor, business_id, branch_id=None):
    business, context, branches = _report_scope(actor, business_id)
    if branch_id is not None and not branches.filter(pk=branch_id).exists():
        raise PermissionDenied()
    eligible = branches.filter(pk=branch_id) if branch_id is not None else branches
    doctors = _report_doctors(business, context, eligible).order_by("user__full_name", "pk")
    return {
        "branches": list(branches.order_by("name", "pk").values("id", "name")),
        "doctors": [{"id": row["id"], "name": row["user__full_name"]} for row in doctors.values("id", "user__full_name")],
        "default_doctor_id": context.member_id,
    }


def _report_birth_date(actor, business, patient):
    if not patient.demographics_encrypted:
        return None
    write_patient_audit(actor=actor, business=business, patient=patient, action=MedicalAuditEvent.Actions.READ)
    try:
        value = patient_demographics(patient).get("date_of_birth")
        birth_date = date.fromisoformat(value)
        return birth_date if birth_date.isoformat() == value else None
    except (MedicalDataUnavailable, MedicalKeyUnavailable, TypeError, ValueError):
        return None


def _preview_scope(actor, business_id, branch_id, doctor_id):
    business, context, branches = _report_scope(actor, business_id)
    if branch_id is not None:
        branches = branches.filter(pk=branch_id)
    selected = list(branches.order_by("pk").values("id", "name"))
    doctor_id = context.member_id if doctor_id is None else doctor_id
    doctor = _report_doctors(business, context, branches).filter(pk=doctor_id).select_related("user").first()
    if not selected or doctor is None:
        raise PermissionDenied()
    return business, doctor, selected, context


def _can_save(actor, business, doctor, branches):
    try:
        context = assert_medical_role_permission(actor, business, "medical_documents", "create")
    except PermissionDenied:
        return False
    all_doctors = context.kind == MedicalRoleAssignment.Kinds.HEAD and context.scope == "business"
    if doctor.pk != context.member_id and not all_doctors:
        return False
    if context.all_branches:
        return True
    return MedicalRoleAssignment.objects.filter(pk=context.assignment_id,
        branches__pk__in=[branch["id"] for branch in branches]).count() == len(branches)


def _period_bounds(timezone_name, date_from, date_to):
    try:
        business_tz = ZoneInfo(timezone_name)
        end = datetime.combine(date_to + timedelta(days=1), time.min, business_tz)
    except (ZoneInfoNotFoundError, ValueError, OverflowError) as error:
        raise ValidationError({"date_to": "Cannot resolve the reporting period."}) from error
    start = datetime.combine(date_from, time.min, business_tz)
    return start, end, business_tz


def _count_unverified_visits(business, branch_ids, start, end, exams):
    # The registrar and the current resource owner cannot establish historical authorship.
    return MedicalActualVisit.objects.filter(
        appointment__business=business, appointment__branch__business=business,
        appointment__branch_id__in=branch_ids, appointment__service__business=business,
        appointment__status=Appointment.Statuses.COMPLETED,
        patient__business=business, patient__client__business=business,
        patient__client_id=F("appointment__client_id"), started_at__gte=start, started_at__lt=end,
    ).filter(~Exists(exams.filter(appointment_id=OuterRef("appointment_id")))).count()


def _count_visits(actor, business, doctor_id, branch_ids, start, end, business_tz, exams):
    patient_days = list(
        exams
        .filter(branch_id__in=branch_ids, primary_clinician_id=doctor_id,
                appointment__status=Appointment.Statuses.COMPLETED,
                started_at__gte=start, started_at__lt=end)
        .annotate(date=TruncDate("started_at", tzinfo=business_tz))
        .values("date", "patient_id")
        .annotate(visits=Count("appointment_id"))
        .order_by("date")
    )
    patients = PatientProfile.objects.filter(business=business, client__business=business).only(
        "business", "client", "revision", "demographics_encrypted",
    ).in_bulk({group["patient_id"] for group in patient_days})
    birth_dates = {patient_id: _report_birth_date(actor, business, patient) for patient_id, patient in patients.items()}
    daily = {}
    for group in patient_days:
        day = group["date"]
        visits = group["visits"]
        row = daily.setdefault(day, {"date": day, "visits": 0, "child_visits": 0, "unknown_age_visits": 0})
        row["visits"] += visits
        child = child_at_visit(birth_dates.get(group["patient_id"]), day)
        if child is None:
            row["unknown_age_visits"] += visits
        elif child:
            # The main sheet says "under 14". The 14th birthday is outside this column.
            row["child_visits"] += visits

    rows = list(daily.values())
    return {"rows": rows, "total_visits": sum(row["visits"] for row in rows),
            "total_child_visits": sum(row["child_visits"] for row in rows),
            "total_unknown_age_visits": sum(row["unknown_age_visits"] for row in rows),
            "columns": ["visits", "child_visits"], "ready_to_issue": False}, birth_dates


def calculate_057_snapshot(*, actor, business_id, date_from, date_to, branch_id=None, doctor_id=None,
                           include_quality=False):
    business, doctor, branches, context = _preview_scope(actor, business_id, branch_id, doctor_id)
    branch_ids = [branch["id"] for branch in branches]
    start, end, business_tz = _period_bounds(business.timezone, date_from, date_to)
    exams = _finalized_exams(business)
    report, birth_dates = _count_visits(actor, business, doctor.pk, branch_ids, start, end, business_tz, exams)
    scoped_exams = exams.filter(branch_id__in=branch_ids, primary_clinician_id=doctor.pk,
        appointment__status=Appointment.Statuses.COMPLETED, started_at__gte=start, started_at__lt=end)
    statistics = VisitStatistics(business_tz, birth_dates)
    prevention = PreventionStatistics(actor, business_tz)
    surgery = SurgeryStatistics(business_tz)
    courses = CourseStatistics(business_tz)
    orthodontics = OrthodonticStatistics(business_tz, birth_dates)
    prosthetics = ProstheticStatistics(business_tz)
    versions = prevention.collect(statistics.collect(report_versions(actor, business, scoped_exams)))
    versions = prosthetics.collect(orthodontics.collect(courses.collect(surgery.collect(versions))))
    fillings, classified, sources = calculate_fillings(actor=actor, business=business, versions=versions,
        business_tz=business_tz, include_sources=include_quality)
    report["visit_statistics"] = statistics.report(fillings)
    report["prevention"] = prevention.report()
    surgical_metrics = surgery.report()
    if surgical_metrics:
        report["surgery"] = surgical_metrics
    course_metrics = courses.report()
    if course_metrics:
        report["courses"] = course_metrics
    ortho_metrics = orthodontics.report()
    if ortho_metrics:
        report["orthodontics"] = ortho_metrics
    if prosthetic_metrics := prosthetics.report():
        report["prosthetics"] = prosthetic_metrics
    if fillings is not None:
        report["fillings"] = fillings
    snapshot = hashlib.sha256(json.dumps({
        "layout": FORM_057_LAYOUT_REVISION, "business": [business.pk, business.name, business.timezone],
        "doctor": [doctor.pk, doctor.user.full_name], "branches": branches,
        "period": [date_from, date_to], "report": report,
        **({"classified_versions": classified} if classified else {}),
        **({"visit_versions": statistics.confirmed_versions} if statistics.confirmed_versions else {}),
        **({"prevention_versions": prevention.sources} if prevention.sources else {}),
        **({"surgery_versions": surgery.versions} if surgery.versions else {}),
        **({"course_versions": courses.versions} if courses.versions else {}),
        **({"orthodontic_versions": orthodontics.versions} if orthodontics.versions else {}),
        **({"prosthetic_versions": prosthetics.versions} if prosthetics.versions else {}),
    }, default=str, sort_keys=True).encode()).hexdigest()
    result = {**report, "snapshot": snapshot, "can_save": _can_save(actor, business, doctor, branches)}
    if sources:
        result["filling_sources"] = sources
    if include_quality and context.kind == MedicalRoleAssignment.Kinds.HEAD and context.scope == "business":
        unverified = _count_unverified_visits(business, branch_ids, start, end, exams)
        if unverified:
            result["branch_unverified_visits"] = unverified
    return business, doctor, branches, result


@transaction.atomic
def preview_057_visits(**filters):
    return calculate_057_snapshot(**filters, include_quality=True)[3]
