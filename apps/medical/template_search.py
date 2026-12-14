import unicodedata

from django.db.models import OuterRef, Subquery
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.branches.access import accessible_branches
from apps.branches.catalog import booking_offers
from .models import MedicalDocumentTemplateRevision
from .owner_reads import can_read_medical_as_owner


def _text(value):
    return unicodedata.normalize("NFKC", value).strip().casefold()


def template_search_filters(*, q="", language="", category="", specialty="", service_id=None):
    for value in (q, category, specialty):
        if not isinstance(value, str) or len(value) > 255:
            raise ValidationError({"search": "Provide search text of at most 255 characters."})
    if language not in ("", "ru", "kk", "en"):
        raise ValidationError({"language": "Select a supported template language."})
    if service_id is not None and (type(service_id) is not int or service_id <= 0):
        raise ValidationError({"service_id": "Select a valid service identifier."})
    return {"q": _text(q), "language": language, "category": _text(category),
            "specialty": _text(specialty), "service_id": service_id}


def _matches(payload, filters):
    metadata = payload.get("metadata", {"language": "", "category": "", "specialty": "", "services": []})
    if filters["language"] and metadata["language"] != filters["language"]:
        return False
    if any(filters[field] and filters[field] not in _text(metadata[field]) for field in ("category", "specialty")):
        return False
    if filters["service_id"] is not None and all(item["id"] != filters["service_id"] for item in metadata["services"]):
        return False
    if "branch_services" in filters and not any(
        item["id"] in filters["branch_services"] and (not filters["service_id"] or item["id"] == filters["service_id"])
        for item in metadata["services"]
    ):
        return False
    values = [payload["template"]["title"], metadata["category"], metadata["specialty"],
              *[item["name"] for item in metadata["services"]]]
    return not filters["q"] or any(filters["q"] in _text(value) for value in values)


REVIEW_FILTERS = ("all", "draft", "pending", "approved", "rejected")


def catalog_versions(versions, review_state, activity="all"):
    """Narrow an already authorized set of current versions before paging."""
    if review_state not in REVIEW_FILTERS or activity not in ("all", "active", "inactive"):
        raise ValidationError({"catalog": "Select a supported review and activity filter."})
    if activity != "all":
        versions = versions.filter(template__is_active=activity == "active")
    if review_state == "draft":
        return versions.filter(review__isnull=True)
    if review_state != "all":
        return versions.filter(review__state=review_state)
    return versions


def catalog_template_page(*, actor, business, context, versions, filters, before_id, limit, branch_id=None):
    """Branch narrows the catalog by actual service offers. It never grants a template right."""
    branches = accessible_branches(actor, business, active_only=True)
    if context is None:
        if not can_read_medical_as_owner(actor, business):
            raise PermissionDenied()
    elif not context.all_branches:
        branches = branches.filter(pk__in=context.branch_ids)
    choices = list(branches.order_by("name", "pk").select_related("business"))
    if branch_id is not None:
        if type(branch_id) is not int or branch_id <= 0:
            raise ValidationError({"branch_id": "Select a valid branch."})
        branch = next((item for item in choices if item.pk == branch_id), None)
        if branch is None:
            raise PermissionDenied()
        filters = {**filters, "branch_services": {offer.service_id for offer in booking_offers([branch])}}
    latest = MedicalDocumentTemplateRevision.objects.filter(
        template_id=OuterRef("template_id"), review__state="approved").order_by("-revision").values("revision")[:1]
    page = search_template_page(actor=actor, business=business,
        versions=versions.select_related("author").annotate(approved_revision=Subquery(latest)),
        filters=filters, before_id=before_id, limit=limit, catalog=True)
    return {**page, "branches": [{"id": item.pk, "name": item.name} for item in choices]}


def search_template_page(*, actor, business, versions, filters, before_id, limit, catalog=False):
    """Search authorized versions only; retain encrypted storage and audit each decrypted candidate."""
    from .template_services import read_template_version_payload

    if before_id is not None and (type(before_id) is not int or before_id <= 0):
        raise ValidationError({"before_id": "Provide a valid cursor."})
    if type(limit) is not int or not 1 <= limit <= 50:
        raise ValidationError({"limit": "Select a page size from 1 to 50."})
    if catalog and "branch_services" in filters and not filters["branch_services"]:
        return {"results": [], "next_before_id": None}
    rows = []
    cursor = before_id
    while True:
        candidates = versions.filter(template_id__lt=cursor) if cursor is not None else versions
        batch = list(candidates.order_by("-template_id")[:50])
        if not batch:
            return {"results": rows, "next_before_id": None}
        for version in batch:
            payload = read_template_version_payload(actor=actor, business=business, version=version)
            if not _matches(payload, filters):
                continue
            if len(rows) == limit:
                return {"results": rows, "next_before_id": rows[-1]["template_id"]}
            review = payload["review"]
            if catalog and review:
                review = {"state": review["state"]}
            rows.append({"template_id": version.template_id, "version_id": version.pk,
                "revision": version.revision, "current_revision": version.template.revision,
                "title": payload["template"]["title"], "created_at": version.created_at,
                "review": review, "availability": payload["availability"],
                **({"author_name": version.author.full_name, "by_me": version.author_id == actor.pk,
                    "available_revision": version.approved_revision if version.template.is_active else None,
                    "scope": "common" if version.template.owner_member_id is None else "personal"} if catalog else {}),
                **({"library_source": payload["library_source"]} if catalog and "library_source" in payload else {}),
                **({"metadata": payload["metadata"]} if "metadata" in payload else {})})
        if len(batch) < 50:
            return {"results": rows, "next_before_id": None}
        cursor = batch[-1].template_id
