"""Explicit versions of a branch service's material preparation."""
from django.db import connection, transaction
from django.shortcuts import get_object_or_404
from rest_framework.exceptions import ValidationError

from apps.branches.access import assert_branch_access
from apps.branches.schedule import booking_terms
from apps.businesses.access import Actions, Resources, assert_can
from apps.core.audit import write_actor_audit_log
from apps.core.domain_errors import InvalidTransition
from apps.core.idempotency import CRMCommandResult
from apps.core.models import AuditLog
from apps.services.models import Service

from . import stock
from .stock_models import StockMaterial, StockServiceKitVersion


def kit_schema_available():
    return StockServiceKitVersion._meta.db_table in connection.introspection.table_names()


def _assert_kit_view(actor, business, branch):
    assert_branch_access(actor, business, branch, active=True)
    stock.assert_internal_authority(business)
    stock.assert_catalog(actor, business, Actions.VIEW)


def service_for_kit(actor, business, branch, service_id, *, edit=False, lock=False):
    if edit:
        stock.assert_shared_catalog_edit(actor, business, branch)
    else:
        _assert_kit_view(actor, business, branch)
    services = Service.objects.filter(business=business, is_active=True, is_archived=False)
    service = get_object_or_404(services.select_for_update() if lock else services, pk=service_id)
    if edit:
        assert_can(actor, business, Resources.CLINIC_SERVICES, Actions.UPDATE, obj=service)
    booking_terms(business, service, None, branch)
    return service


def version_metadata(version):
    return {"id": version.pk, "revision": version.revision, "name": version.name, "service": version.service_id}


def _version_rows(business, branch):
    return StockServiceKitVersion.objects.filter(branch=branch, branch__business=business, service__business=business,
        service__is_active=True, service__is_archived=False).select_related("service").order_by("-pk")


def list_kits(actor, business, branch, service_id=None, before=None):
    if service_id is None:
        _assert_kit_view(actor, business, branch)
        service = None
    else:
        service = service_for_kit(actor, business, branch, service_id)
    if not kit_schema_available():
        return {"available": False, "items": [], "next": None}
    rows = _version_rows(business, branch)
    if service is not None:
        rows = rows.filter(service=service)
    elif not branch.uses_business_defaults:
        rows = rows.filter(service__branch_offers__branch=branch, service__branch_offers__business=business,
                           service__branch_offers__is_active=True)
    if before is not None:
        rows = rows.filter(pk__lt=before)
    versions = list(rows[:21])
    ids = {line["material"] for version in versions[:20] for line in version.lines}
    materials = {material.pk: material for material in stock.material_rows(business, branch).filter(pk__in=ids)}
    entries = []
    for version in versions[:20]:
        available = all(line["material"] in materials for line in version.lines)
        entries.append(version_metadata(version) | {"service_name": version.service.name, "available": available, "items": [
            {"material": stock.material_item(materials[line["material"]]), "quantity": line["quantity"]}
            for line in version.lines
        ] if available else []})
    return {"available": True, "items": entries, "next": versions[19].pk if len(versions) > 20 else None}


@transaction.atomic
def save_kit(actor, business, branch, service_id, *, expected_revision, name, lines):
    service = service_for_kit(actor, business, branch, service_id, edit=True, lock=True)
    if not kit_schema_available():
        raise InvalidTransition("Install the service kit schema to save versions.")
    current = _version_rows(business, branch).filter(service=service).order_by("-revision").first()
    current_revision = current.revision if current else 0
    if current_revision != expected_revision:
        raise stock.StaleStock()
    ids = [line["material"] for line in lines]
    materials = StockMaterial.objects.filter(business=business).in_bulk(ids)
    if len(ids) != len(materials):
        raise ValidationError({"lines": "stock_invalid_material"})
    normalized = []
    for line in sorted(lines, key=lambda item: item["material"]):
        material = materials[line["material"]]
        stock.quantity_valid(material, line["quantity"])
        if line["quantity"] == stock.ZERO:
            raise ValidationError({"quantity": "stock_positive_quantity"})
        normalized.append({"material": material.pk, "quantity": str(line["quantity"])})
    if current and name == current.name and normalized == current.lines:
        return CRMCommandResult(data=version_metadata(current), status_code=200, resource=service)
    version = StockServiceKitVersion.objects.create(branch=branch, service=service, author=actor,
        revision=current_revision + 1, name=name, lines=normalized)
    write_actor_audit_log(actor=actor, business=business, action=AuditLog.Actions.CREATE, instance=service,
        metadata={"kind": "stock_service_kit_version", "branch_id": branch.pk, "kit_version": version_metadata(version)})
    return CRMCommandResult(data=version_metadata(version), status_code=201, resource=service)


def kit_for_preparation(actor, appointment, version_id):
    if not kit_schema_available():
        raise InvalidTransition("This material kit is unavailable for the visit.")
    versions = _version_rows(appointment.business, appointment.branch)
    if appointment.service_id:
        versions = versions.filter(service_id=appointment.service_id)
    version = versions.filter(pk=version_id).first()
    if version is None:
        raise InvalidTransition("This material kit is unavailable for the visit.")
    service_for_kit(actor, appointment.business, appointment.branch, version.service_id)
    return version_metadata(version)
