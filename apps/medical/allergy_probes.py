"""Encrypted, append-only patient reports. They do not modify diagnoses or signed encounters."""
import json

from django.db import transaction
from django.utils import timezone
from rest_framework import serializers
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.branches.models import Branch
from apps.businesses.access import Actions, Resources, assert_can
from apps.businesses.models import Business
from apps.clients.models import Client
from apps.core.domain_errors import InvalidTransition
from apps.core.idempotency import CRMCommandResult, run_idempotent_crm_command
from apps.scheduling.availability import business_zone
from apps.scheduling.models import Appointment
from .appointment_access import assert_assigned_medical_appointment
from .audit import write_patient_audit
from .identity_crypto import decrypt_medical_value, encrypt_medical_value, medical_request_digest
from .models import MedicalAuditEvent, PatientAllergyProbe, PatientProfile
from .owner_reads import owner_medical_appointments
from .participation_access import active_treatment_participations
from .role_access import assert_medical_branch_permission


class ProbeResult(serializers.Serializer):
    substance = serializers.CharField(max_length=100)
    result = serializers.ChoiceField(choices=("positive", "negative", "inconclusive"))


class AllergyProbeInput(serializers.Serializer):
    expected_revision = serializers.IntegerField(min_value=0)
    tested_on = serializers.DateField()
    source = serializers.ChoiceField(choices=("report", "patient", "clinic"))
    results = ProbeResult(many=True, min_length=1, max_length=32)
    notes = serializers.CharField(max_length=1500, allow_blank=True, default="")

    def validate_results(self, rows):
        names = {" ".join(row["substance"].casefold().split()) for row in rows}
        if len(names) != len(rows):
            raise ValidationError("Provide one result per substance.")
        return rows


class ProbeScope(serializers.Serializer):
    business_id = serializers.IntegerField(min_value=1)
    branch_id = serializers.IntegerField(min_value=1)
    client_id = serializers.IntegerField(min_value=1)
    appointment_id = serializers.IntegerField(min_value=1, required=False)


class ProbeHistoryQuery(ProbeScope):
    before_revision = serializers.IntegerField(min_value=1, required=False)


class ProbeCommand(ProbeScope):
    appointment_id = serializers.IntegerField(min_value=1)
    probe = AllergyProbeInput()


def _context(*, actor, business_id, branch_id, client_id, appointment_id=None):
    business = Business.objects.select_for_update().filter(pk=business_id).first()
    if not business:
        raise PermissionDenied()
    branch = Branch.objects.filter(business=business, pk=branch_id).first()
    role = assert_medical_branch_permission(actor, business, "medical_records", "view", branch=branch)
    if role.kind not in ("doctor", "head"):
        raise PermissionDenied()
    client = Client.objects.filter(pk=client_id, business=business, is_archived=False).first()
    if not client:
        raise PermissionDenied()
    assert_can(actor, business, Resources.CLIENTS, Actions.VIEW, obj=client)
    appointment = None
    if appointment_id:
        if role.director:
            appointment = owner_medical_appointments(business).filter(pk=appointment_id, is_archived=False).first()
        else:
            appointment, _ = assert_assigned_medical_appointment(
                actor=actor, business=business, appointment_id=appointment_id)
        if not appointment or appointment.client_id != client.pk or appointment.branch_id != branch.pk:
            raise PermissionDenied()
        assert_can(actor, business, Resources.APPOINTMENTS, Actions.VIEW, obj=appointment)
    elif not role.director:
        # Before a booking exists a name match is not a treatment relationship.
        if not active_treatment_participations(actor=actor, business=business).filter(
                patient__client=client, branch=branch).exists():
            assigned = Appointment.objects.filter(business=business, branch=branch, client=client,
                resource__linked_user=actor, is_archived=False, status__in=("created", "confirmed", "rescheduled")
            ).order_by("pk").first()
            if not assigned:
                raise PermissionDenied()
            assert_assigned_medical_appointment(actor=actor, business=business, appointment_id=assigned.pk)
            assert_can(actor, business, Resources.APPOINTMENTS, Actions.VIEW, obj=assigned)

    patient = PatientProfile.objects.select_for_update().filter(business=business, client=client).first()
    try:
        assert_medical_branch_permission(actor, business, "medical_records", "create", branch=branch)
        can_add = patient is not None
    except PermissionDenied:
        can_add = False
    return business, patient, appointment, can_add


def _crypto(patient, revision):
    return dict(business_id=patient.business_id, subject_id=patient.pk, purpose=f"allergy_probe_{revision}")


def _history(patient):
    return PatientAllergyProbe.objects.filter(patient=patient, audit__business_id=patient.business_id,
        audit__patient=patient, appointment__business_id=patient.business_id, appointment__client_id=patient.client_id
    ).order_by("-revision")


@transaction.atomic
def read_allergy_probes(*, actor, before_revision=None, **scope):
    business, patient, _, can_add = _context(actor=actor, **scope)
    if patient is None:
        return {"profile_required": True, "can_add": False}
    write_patient_audit(actor=actor, business=business, patient=patient, action="read")
    history = _history(patient)
    latest = history.values_list("revision", flat=True).first() or 0
    if before_revision:
        history = history.filter(revision__lt=before_revision)
    rows = list(history.select_related("audit__actor")[:11])
    entries = []
    for row in rows[:10]:
        data = json.loads(decrypt_medical_value(row.content_encrypted, **_crypto(patient, row.revision)))
        entries.append({**data, "revision": row.revision, "created_at": row.created_at,
                        "author": row.audit.actor.full_name})
    return {"revision": latest, "can_add": can_add, "entries": entries,
            "next_before": entries[-1]["revision"] if len(rows) > 10 else None}


def _append(*, actor, business, appointment, patient, probe):
    if probe["tested_on"] > timezone.localdate(timezone=business_zone(business)):
        raise ValidationError({"tested_on": "Select the date of an existing test."})
    latest = patient.allergy_probes.order_by("-revision").values_list("revision", flat=True).first() or 0
    if latest != probe["expected_revision"]:
        raise InvalidTransition("New results are available. Review the current history.",
                                errors={"expected_revision": "Reload the test history."})
    content = {k: probe[k] for k in ("results", "source", "notes")}
    content["tested_on"] = probe["tested_on"].isoformat()
    encrypted = encrypt_medical_value(json.dumps(content, ensure_ascii=False), **_crypto(patient, latest + 1))
    audit = write_patient_audit(actor=actor, business=business, patient=patient,
                                action=MedicalAuditEvent.Actions.PATIENT_UPDATED)
    return PatientAllergyProbe.objects.create(patient=patient, appointment=appointment, audit=audit,
                                              revision=latest + 1, content_encrypted=encrypted)


def append_booking_probe(*, actor, appointment, probe):
    """Inside the idempotent, atomic create-record command, before its public side effects."""
    business, patient, visit, allowed = _context(actor=actor, business_id=appointment.business_id,
        client_id=appointment.client_id, branch_id=appointment.branch_id, appointment_id=appointment.pk)
    if not allowed:
        raise PermissionDenied()
    _append(actor=actor, business=business, appointment=visit, patient=patient, probe=probe)


@transaction.atomic
def record_allergy_probe(*, actor, idempotency_key, probe, **scope):
    if not idempotency_key or not idempotency_key.strip() or len(idempotency_key) > 128:
        raise ValidationError({"idempotency_key": "Provide a valid command key."})
    business, patient, visit, allowed = _context(actor=actor, **scope)
    if not allowed or not visit:
        raise PermissionDenied()

    def operation():
        row = _append(actor=actor, business=business, appointment=visit, patient=patient, probe=probe)
        return CRMCommandResult(data={"revision": row.revision}, status_code=201, resource=row)

    data = {**probe, "tested_on": probe["tested_on"].isoformat()}
    result = run_idempotent_crm_command(business=business, actor=actor, action="medical.allergy_probe.record",
        idempotency_key=medical_request_digest({"key": idempotency_key}, business_id=business.pk),
        payload={"patient": patient.pk, "appointment": visit.pk,
                 "fingerprint": medical_request_digest(data, business_id=business.pk)}, operation=operation)
    return result.data
