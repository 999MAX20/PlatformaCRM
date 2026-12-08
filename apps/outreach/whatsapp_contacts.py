from collections import defaultdict

from django.db.models import F, OuterRef, Q, Subquery
from django.db.models.fields.json import KeyTextTransform
from rest_framework.exceptions import PermissionDenied

from apps.branches.access import assert_all_branch_access
from apps.businesses.access import Actions, Resources, assert_can, user_scope_for
from apps.businesses.capabilities import assert_resource_enabled
from apps.businesses.models import RolePermission
from apps.clients.identity import normalize_phone
from apps.integrations.whatsapp.contact_book import contact_phone
from apps.integrations.whatsapp_coexistence_models import WhatsAppBookContact
from apps.outreach.workspace import contact_queryset


PAGE_SIZE = 20


def list_whatsapp_contacts(business, actor, *, term, page):
    assert_resource_enabled(business, Resources.CLIENTS)
    assert_can(actor, business, Resources.CLIENTS, Actions.VIEW)
    if user_scope_for(actor, business, Resources.CLIENTS, Actions.VIEW) != RolePermission.Scopes.BUSINESS:
        raise PermissionDenied("The WhatsApp address book requires business-wide contact access.")
    assert_all_branch_access(actor, business)

    contacts = WhatsAppBookContact.objects.alias(
        current_revision=KeyTextTransform("setup_revision", "channel__config_json"),
    ).filter(
        channel__bot__business=business, channel__channel="whatsapp",
        channel__status__in=["active", "paused"], removed=False,
        current_revision=F("setup_revision"),
    ).exclude(channel__bot__settings_json__has_key="_deleted_at")
    latest = contacts.filter(phone=OuterRef("phone")).order_by("-source_time_ms", "-pk")
    contacts = contacts.filter(pk=Subquery(latest.values("pk")[:1]))
    if term:
        match = Q(name__icontains=term)
        if number := normalize_phone(term):
            match |= Q(phone__contains=number)
        contacts = contacts.filter(match)
    start = (page - 1) * PAGE_SIZE
    rows = list(contacts.order_by("name", "pk")[start:start + PAGE_SIZE + 1])
    visible = rows[:PAGE_SIZE]
    patients = _matching_patients(business, actor, {contact.phone for contact in visible})
    return {
        "contacts": [_contact_row(contact, patients[contact.phone]) for contact in visible],
        "has_more": len(rows) > PAGE_SIZE,
    }


def _matching_patients(business, actor, phones):
    variants = phones | {f"8{number[1:]}" for number in phones if len(number) == 11 and number.startswith("7")}
    variants |= {f"+{number}" for number in variants}
    clients, _ = contact_queryset(business, actor)
    matches = defaultdict(list)
    # Match both identity fields without overwriting names or choosing between a shared-number family.
    for client in clients.filter(Q(normalized_phone__in=phones) | Q(whatsapp_id__in=variants)).only(
            "id", "full_name", "normalized_phone", "whatsapp_id"):
        for phone in {client.normalized_phone, contact_phone(client.whatsapp_id)} & phones:
            matches[phone].append(client)
    return matches


def _contact_row(contact, matches):
    patient = matches[0] if len(matches) == 1 else None
    return {
        "id": contact.pk, "name": contact.name,
        "whatsapp_tail": contact.phone[-4:], "match_count": len(matches),
        "client_id": patient.pk if patient else None,
        "client_name": patient.full_name if patient else "",
    }
