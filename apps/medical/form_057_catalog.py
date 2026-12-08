from django.db import transaction
from django.db.models import OuterRef, Subquery
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.branches.access import accessible_branches, assert_all_branch_access
from apps.branches.models import Branch
from apps.businesses.access import Actions, Resources, assert_can
from apps.businesses.models import Business
from apps.core.audit import write_actor_audit_log
from apps.core.domain_errors import InvalidTransition
from apps.core.models import AuditLog
from apps.services.models import Service
from .appointment_access import assert_assigned_medical_appointment
from .form_057_models import Form057CatalogRevision
from .role_access import assert_medical_role_permission


def _catalog_service(actor, business_id, service_id, *, write=False):
    businesses = Business.objects.select_for_update() if write else Business.objects
    business = businesses.filter(pk=business_id, business_type=Business.BusinessTypes.DENTISTRY).first()
    context = assert_medical_role_permission(actor, business, "medical_documents", "view")
    if context.kind != "head" or context.scope != "business":
        raise PermissionDenied()
    scope = assert_can(actor, business, Resources.CLINIC_SERVICES, Actions.UPDATE)
    assert_all_branch_access(actor, business)
    allowed = accessible_branches(actor, business, active_only=True)
    if not context.all_branches:
        allowed = allowed.filter(medical_assignments__pk=context.assignment_id)
    if scope.scope != "business" or Branch.objects.filter(business=business, is_active=True,
            archived_at__isnull=True).exclude(pk__in=allowed.values("pk")).exists():
        raise PermissionDenied()
    services = Service.objects.select_for_update() if write else Service.objects
    service = services.filter(pk=service_id, business=business, is_archived=False).first()
    if service is None:
        raise PermissionDenied()
    return business, service


def _current(service):
    return Form057CatalogRevision.objects.filter(service=service).order_by("-pk").first()


def _serialize(version):
    return {"version_id": version.pk if version else None, "indication": (version.indication or None) if version else None}


def read_catalog_category(*, actor, business_id, service_id):
    _, service = _catalog_service(actor, business_id, service_id)
    return _serialize(_current(service))


def suggest_catalog_category(*, actor, business_id, service_id, appointment_id):
    business = Business.objects.filter(pk=business_id, business_type=Business.BusinessTypes.DENTISTRY).first()
    appointment, _ = assert_assigned_medical_appointment(actor=actor, business=business, appointment_id=appointment_id)
    services = Service.objects.filter(business=business, pk=service_id, is_active=True, is_archived=False)
    if not appointment.branch.uses_business_defaults:
        services = services.filter(branch_offers__branch_id=appointment.branch_id, branch_offers__is_active=True)
    service = services.first()
    if service is None:
        raise PermissionDenied()
    return _serialize(_current(service))


@transaction.atomic
def save_catalog_category(*, actor, business_id, service_id, indication, expected_version_id):
    business, service = _catalog_service(actor, business_id, service_id, write=True)
    current = _current(service)
    previous = _serialize(current)
    if previous["indication"] == indication and previous["version_id"] == expected_version_id:
        return previous
    if previous["version_id"] != expected_version_id:
        raise InvalidTransition("The catalogue category changed. Reload it before saving.")
    version = Form057CatalogRevision.objects.create(service=service, indication=indication or "", created_by=actor)
    write_actor_audit_log(actor=actor, business=business, action=AuditLog.Actions.CREATE, instance=version,
                          metadata={"service_id": service.pk, "previous_version_id": expected_version_id})
    return _serialize(version)


def latest_categories(business_id, service_ids):
    versions = Form057CatalogRevision.objects.filter(service_id=OuterRef("pk")).order_by("-pk")
    ids = Service.objects.filter(business_id=business_id, pk__in=service_ids).annotate(
        current=Subquery(versions.values("pk")[:1])).values("current")
    return {version.service_id: version for version in Form057CatalogRevision.objects.filter(pk__in=ids)}


def pin_filling_categories(items, current_categories, previous_items):
    for item in items:
        service_id = item.get("service_id")
        indication = item.get("filling_indication")
        previous = previous_items.get(item["id"])
        same = previous and previous.get("service_id") == service_id and previous.get("filling_indication") == indication
        category = current_categories.get(service_id)
        expected = (previous.get("filling_catalog_version_id") if same else
                    category.pk if category and category.indication == indication else None)
        supplied = item.pop("filling_catalog_version_id", None)
        if supplied is not None and supplied != expected:
            raise ValidationError({"content": "The referenced catalogue version does not match this performed treatment."})
        if expected is not None:
            item["filling_catalog_version_id"] = expected
