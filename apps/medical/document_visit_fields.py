"""Capture only optional facts requested by a template, never the patient's latest visit."""

from datetime import date
from zoneinfo import ZoneInfo

from apps.businesses.access import Actions, Resources, assert_can
from apps.clients.models import Client
from apps.scheduling.models import Appointment

from .identity_crypto import MedicalDataUnavailable


VISIT_FIELDS = ("patient.phone", "appointment.service", "appointment.scheduled_at")
_LIMITS = {"patient.phone": 32, "appointment.service": 255, "appointment.scheduled_at": 16}


def age_on_date(birth, day):
    if not birth:
        return ""
    try:
        born = date.fromisoformat(birth)
    except (TypeError, ValueError):
        return ""
    if born > day:
        return ""
    return str(day.year - born.year - ((day.month, day.day) < (born.month, born.day)))


def capture_visit_fields(*, actor, business, encounter, identity, fields):
    """No extra client/appointment data in snapshots of unrelated templates."""
    selected = set(fields).intersection(VISIT_FIELDS)
    result = {}
    if "patient.phone" in selected:
        client = Client.objects.select_for_update().filter(
            pk=identity["client_id"], business=business).first()
        if not client:
            raise MedicalDataUnavailable()
        assert_can(actor, business, Resources.CLIENTS, Actions.VIEW, obj=client)
        result["patient.phone"] = client.phone.strip()
    if selected.intersection(("appointment.service", "appointment.scheduled_at")):
        # Avoid locking the nullable service side of an outer join on PostgreSQL.
        visit = Appointment.objects.select_for_update().filter(
            pk=encounter.appointment_id, business=business, branch_id=encounter.branch_id,
            client_id=identity["client_id"]).first()
        if not visit:
            raise MedicalDataUnavailable()
        if "appointment.service" in selected:
            name = ""
            if visit.service_id:
                if visit.service.business_id != business.pk:
                    raise MedicalDataUnavailable()
                name = visit.service.name.strip()
            result["appointment.service"] = name
        if "appointment.scheduled_at" in selected:
            local = visit.start_at.astimezone(ZoneInfo(business.timezone))
            result["appointment.scheduled_at"] = local.strftime("%d.%m.%Y %H:%M")
    validate_visit_fields(result, fields)
    return result


def validate_visit_fields(values, fields):
    if (not isinstance(values, dict) or set(values) != set(fields).intersection(VISIT_FIELDS)
            or any(not isinstance(v, str) or len(v) > _LIMITS[k] for k, v in values.items())):
        raise MedicalDataUnavailable()


def unprinted_requirements(rules, fields):
    """A clinic can require a fact to be present without putting its value on the form."""
    if not rules:
        return set()
    return set(rules["rule"]["required_fields"]).intersection(VISIT_FIELDS).difference(fields)


def capture_visit_requirements(*, actor, business, encounter, snapshot):
    from .document_rendering import template_fields
    needed = unprinted_requirements(snapshot["document_rules"], template_fields(snapshot["template"]["text"]))
    if needed:
        values = capture_visit_fields(actor=actor, business=business, encounter=encounter,
            identity=snapshot["patient_identity"], fields=needed)
        snapshot["visit_presence"] = {name: bool(value.strip()) for name, value in values.items()}


def validate_visit_snapshot(snapshot):
    from .document_rendering import template_fields
    fields = template_fields(snapshot["template"]["text"])
    validate_visit_fields(snapshot.get("visit_fields", {}), fields)
    needed = unprinted_requirements(snapshot["document_rules"], fields)
    presence = snapshot.get("visit_presence", {})
    if (not isinstance(presence, dict) or set(presence) != needed
            or any(type(flag) is not bool for flag in presence.values())
            or ("visit_presence" in snapshot) != bool(needed)):
        raise MedicalDataUnavailable()


def format_procedures(clinical):
    """Completed treatment and intended plan steps are separate clinical facts."""
    lines = []
    for i, item in enumerate(clinical.get("procedure_items", []), 1):
        teeth = ", ".join(str(tooth) for tooth in item.get("teeth", []))
        line = f"{i}. " + (f"[FDI: {teeth}] " if teeth else "") + item["service_name"]
        description = item["description"].strip()
        if description and description != item["service_name"]:
            line += " — " + description
        lines.append(line)
    return "\n".join(lines)
