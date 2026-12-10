from uuid import uuid4

from django.db import transaction
from django.db.models import OuterRef, Subquery
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError

from apps.branches.access import assert_branch_access
from apps.businesses.access import Actions, Resources, assert_can, can
from apps.businesses.capabilities import assert_resource_enabled
from apps.businesses.models import Business
from apps.core.audit import write_actor_audit_log
from apps.core.domain_errors import InvalidTransition, ModuleDisabled
from apps.core.models import AuditLog
from apps.medical.owner_reads import can_read_medical_as_owner
from apps.medical.role_access import assert_medical_branch_permission
from apps.payments.models import Payment
from apps.procurement import stock

from .models import Appointment, AppointmentBookingPreparation


Kind = AppointmentBookingPreparation.Kind


class PreparationChanged(InvalidTransition):
    error_code = "booking_preparation_changed"
    default_detail = "This booking preparation changed or was already used. Reopen the booking."


def _assert_appointment(actor, appointment):
    business = appointment.business
    if business.business_type != Business.BusinessTypes.DENTISTRY or not appointment.branch_id:
        raise NotFound()
    assert_resource_enabled(business, Resources.APPOINTMENTS)
    assert_can(actor, business, Resources.APPOINTMENTS, Actions.VIEW, obj=appointment)
    assert_branch_access(actor, business, appointment.branch)


def _assert_active(appointment):
    if appointment.is_archived or appointment.status in {Appointment.Statuses.CANCELLED, Appointment.Statuses.NO_SHOW}:
        raise PreparationChanged()


def _assert_payment(actor, appointment, prepared_by_id, *, write=False):
    business = appointment.business
    assert_resource_enabled(business, Resources.PAYMENTS)
    assert_resource_enabled(business, Resources.CLIENTS)
    if not appointment.client_id or appointment.client.is_archived:
        raise PermissionDenied()
    assert_can(actor, business, Resources.CLIENTS, Actions.VIEW, obj=appointment.client)
    candidate = Payment(business=business, client=appointment.client, appointment=appointment, created_by_id=prepared_by_id)
    assert_can(actor, business, Resources.PAYMENTS, Actions.VIEW, obj=candidate)
    if write:
        candidate.created_by = actor
        assert_can(actor, business, Resources.PAYMENTS, Actions.CREATE, obj=candidate)


def _assert_materials(actor, appointment, *, prepare=False):
    assert_branch_access(actor, appointment.business, appointment.branch, active=True)
    if not stock.catalog_allowed(actor, appointment.business, Actions.VIEW) and (
            prepare or not stock.can_consume(actor, appointment.business, appointment)):
        raise PermissionDenied()


def _template_access(actor, business, branch):
    from apps.medical.models import MedicalRoleAssignment

    assert_branch_access(actor, business, branch, active=True)
    if can_read_medical_as_owner(actor, business):
        return None
    context = assert_medical_branch_permission(actor, business, "medical_documents", "view", branch=branch)
    if context.kind not in (MedicalRoleAssignment.Kinds.DOCTOR, MedicalRoleAssignment.Kinds.HEAD):
        raise PermissionDenied()
    return context.kind


def _assert_template(actor, appointment):
    from apps.medical.models import MedicalRoleAssignment

    if not appointment.client_id:
        raise PermissionDenied()
    assert_can(actor, appointment.business, Resources.CLIENTS, Actions.VIEW, obj=appointment.client)
    if _template_access(actor, appointment.business, appointment.branch) == MedicalRoleAssignment.Kinds.DOCTOR:
        if not appointment.resource_id or appointment.resource.linked_user_id != actor.pk:
            raise PermissionDenied()


def _booking_template_versions(business):
    from apps.medical.form_058 import FORM_058_CODE
    from apps.medical.models import MedicalDocumentTemplateRevision

    return MedicalDocumentTemplateRevision.objects.select_related("template").filter(template__business=business,
        template__owner_member__isnull=True, template__is_active=True, review__state="approved").exclude(template__code=FORM_058_CODE)


def _booking_template_option(actor, business, version):
    from apps.medical.template_services import read_template_version_payload

    result = read_template_version_payload(actor=actor, business=business, version=version)
    return {"version_id": version.pk, "title": result["template"]["title"], "revision": version.revision}


@transaction.atomic
def list_booking_templates(*, actor, business_id, branch_id, before_id=None):
    from apps.branches.models import Branch

    business = Business.objects.filter(pk=business_id, business_type=Business.BusinessTypes.DENTISTRY).first()
    if business is None:
        raise NotFound()
    assert_resource_enabled(business, Resources.APPOINTMENTS)
    assert_can(actor, business, Resources.APPOINTMENTS, Actions.CREATE)
    branch = Branch.objects.filter(pk=branch_id, business=business).first()
    if branch is None:
        raise NotFound()
    _template_access(actor, business, branch)

    versions = _booking_template_versions(business)
    latest = versions.filter(template_id=OuterRef("template_id")).order_by("-revision").values("pk")[:1]
    versions = versions.filter(pk=Subquery(latest))
    if before_id is not None:
        versions = versions.filter(template_id__lt=before_id)
    page = list(versions.order_by("-template_id")[:21])
    return {"results": [_booking_template_option(actor, business, version) for version in page[:20]],
            "next_before_id": page[19].template_id if len(page) > 20 else None}


def _shared_template(actor, appointment, version_id):
    version = _booking_template_versions(appointment.business).filter(pk=version_id).first()
    if version is None:
        raise PreparationChanged()
    option = _booking_template_option(actor, appointment.business, version)
    return {"version_id": option["version_id"], "title": option["title"]}


def _materials(appointment, lines):
    ids = [line["material"] for line in lines]
    rows = {item.pk: item for item in stock.material_rows(appointment.business, appointment.branch).filter(pk__in=ids)}
    if len(rows) != len(ids):
        raise ValidationError({"materials": "Choose distinct materials from this clinic."})
    return rows


def prepared_materials_match(payload, *, branch_id, service_id):
    kit = payload.get("kit")
    return branch_id == payload.get("branch") and (not kit or service_id in {None, kit["service"]})


def _audit(actor, appointment, kind, operation, details=None):
    write_actor_audit_log(actor=actor, action=AuditLog.Actions.UPDATE, instance=appointment,
                          metadata={"booking_preparation": kind, "operation": operation, **(details or {})})


def store_booking_preparation(*, actor, appointment, preparation):
    """Called within the appointment creation transaction."""
    if not preparation:
        return
    _assert_appointment(actor, appointment)
    for kind, value in preparation.items():
        if kind == Kind.PAYMENT:
            _assert_payment(actor, appointment, actor.pk, write=True)
            payload = {**value, "amount": str(value["amount"]) if value["amount"] is not None else ""}
        elif kind == Kind.MATERIALS:
            _assert_materials(actor, appointment, prepare=True)
            if appointment.branch_id != value["branch"]:
                raise ValidationError({"materials": "Prepare materials for the visit branch."})
            rows = _materials(appointment, value["lines"])
            for line in value["lines"]:
                if line["quantity"] is not None:
                    stock.quantity_valid(rows[line["material"]], line["quantity"])
            payload = {"branch": value["branch"], "lines": [
                {"material": line["material"], "quantity": str(line["quantity"]) if line["quantity"] is not None else ""}
                for line in value["lines"]
            ]}
            if "kit_version" in value:
                from apps.procurement.stock_kits import kit_for_preparation

                payload["kit"] = kit_for_preparation(actor, appointment, value["kit_version"])
        else:
            _assert_template(actor, appointment)
            _shared_template(actor, appointment, value)
            payload = {"version_id": value}
        AppointmentBookingPreparation.objects.create(token=uuid4(), appointment=appointment, prepared_by=actor, kind=kind, payload=payload)
        details = {"kit": payload["kit"], "lines": payload["lines"]} if "kit" in payload else None
        _audit(actor, appointment, kind, "prepared", details)


def read_booking_preparation(*, actor, appointment):
    _assert_appointment(actor, appointment)
    if appointment.is_archived or appointment.status in {Appointment.Statuses.CANCELLED, Appointment.Statuses.NO_SHOW}:
        return {}
    result = {}
    can_update = can(actor, appointment.business, Resources.APPOINTMENTS, Actions.UPDATE, obj=appointment).allowed
    for row in AppointmentBookingPreparation.objects.filter(appointment=appointment):
        try:
            if row.kind == Kind.PAYMENT:
                _assert_payment(actor, appointment, row.prepared_by_id)
                value = row.payload
                editable = can(actor, appointment.business, Resources.PAYMENTS, Actions.CREATE,
                    obj=Payment(business=appointment.business, appointment=appointment, client=appointment.client, created_by=actor)).allowed
            elif row.kind == Kind.MATERIALS:
                _assert_materials(actor, appointment)
                value = {"items": [], "available": False}
                kit = row.payload.get("kit")
                if prepared_materials_match(row.payload, branch_id=appointment.branch_id, service_id=appointment.service_id):
                    try:
                        materials = _materials(appointment, row.payload["lines"])
                    except ValidationError:
                        pass
                    else:
                        value = {"available": True, "items": [
                            {"material": stock.material_item(materials[line["material"]]), "quantity": line["quantity"]}
                            for line in row.payload["lines"]
                        ]}
                        if kit:
                            value["kit"] = kit
                editable = True
            else:
                _assert_template(actor, appointment)
                try:
                    value = _shared_template(actor, appointment, row.payload["version_id"]) | {"available": True}
                except InvalidTransition:
                    value = {"available": False}
                editable = True
        except (ModuleDisabled, PermissionDenied):
            continue
        result[row.kind] = {"token": row.token, "can_discard": can_update and editable, **value}
    return result


@transaction.atomic
def discard_booking_preparation(*, actor, appointment, token):
    _assert_appointment(actor, appointment)
    _assert_active(appointment)
    assert_can(actor, appointment.business, Resources.APPOINTMENTS, Actions.UPDATE, obj=appointment)
    row = AppointmentBookingPreparation.objects.select_for_update().filter(appointment=appointment, token=token).first()
    if row is None:
        raise PreparationChanged()
    if row.kind == Kind.PAYMENT:
        _assert_payment(actor, appointment, row.prepared_by_id, write=True)
    elif row.kind == Kind.MATERIALS:
        _assert_materials(actor, appointment)
    else:
        _assert_template(actor, appointment)
    row.delete()
    _audit(actor, appointment, row.kind, "discarded")


def consume_booking_preparation(*, actor, appointment, token, kind, template_version=None):
    """Called only from the corresponding authorized domain command, inside its transaction."""
    _assert_appointment(actor, appointment)
    _assert_active(appointment)
    row = AppointmentBookingPreparation.objects.select_for_update().filter(appointment=appointment, token=token, kind=kind).first()
    if row is None or (kind == Kind.TEMPLATE and row.payload["version_id"] != template_version):
        raise PreparationChanged()
    kit = row.payload.get("kit") if kind == Kind.MATERIALS else None
    if kind == Kind.MATERIALS and not prepared_materials_match(
            row.payload, branch_id=appointment.branch_id, service_id=appointment.service_id):
        raise PreparationChanged()
    if kind == Kind.PAYMENT:
        _assert_payment(actor, appointment, row.prepared_by_id, write=True)
    row.delete()
    _audit(actor, appointment, kind, "used", {"kit": kit} if kit else None)
    return row.payload
