import re
from datetime import date

from django.conf import settings
from django.db import transaction
from django.db.models import Exists, OuterRef, Q, Subquery
from django.utils.crypto import constant_time_compare, salted_hmac
from rest_framework import serializers
from rest_framework.exceptions import ValidationError

from apps.activities.models import Segment, SegmentFilter, Tag
from apps.activities.segments import evaluate_segment_queryset
from apps.branches.access import accessible_branches
from apps.branches.models import Branch
from apps.businesses.access import Actions, Resources, assert_can
from apps.clients.identity import normalize_phone
from apps.clients.models import Client
from apps.clients.workspace import client_workspace_filters
from apps.core.crm_filters import dates
from apps.core.crm_read_scope import readable_queryset
from apps.integrations.whatsapp_credentials import whatsapp_access_token_issue
from apps.outreach.audience_history import filter_by_history
from apps.outreach.models import OutreachCampaign, OutreachConsent, OutreachRecipient, OutreachTemplate
from apps.outreach.services import (
    MAX_OUTREACH_TEMPLATE_CHARS, channel_recipient_id, launch_campaign,
    prepare_campaign_recipients, render_message, template_parameter_order, template_variables,
)
from apps.scheduling.models import Appointment


WORKSPACE_CHANNEL = OutreachCampaign.Channels.WHATSAPP
MAX_RECIPIENTS = 100  # One existing delivery batch, with an explicit review of its full audience.


class AudienceInput(serializers.Serializer):
    client_ids = serializers.ListField(child=serializers.IntegerField(min_value=1), max_length=MAX_RECIPIENTS, default=list)
    client = serializers.IntegerField(min_value=1, required=False)
    q = serializers.CharField(max_length=150, allow_blank=True, default="")
    branch = serializers.IntegerField(min_value=1, required=False)
    tag = serializers.IntegerField(min_value=1, required=False)
    segment = serializers.IntegerField(min_value=1, required=False)
    source = serializers.ChoiceField(choices=Client.Sources.values, required=False)
    last_visit_from = serializers.CharField(max_length=10, required=False)
    last_visit_to = serializers.CharField(max_length=10, required=False)
    last_campaign_from = serializers.CharField(max_length=10, required=False)
    last_campaign_to = serializers.CharField(max_length=10, required=False)
    page = serializers.IntegerField(min_value=1, default=1, max_value=1000000)
    template = serializers.IntegerField(min_value=1, allow_null=True, required=False)

    def validate(self, attrs):
        for prefix in ("last_visit", "last_campaign"):
            bounds = dates(attrs, prefix)
            if bounds[0] == date.min:
                raise ValidationError({f"{prefix}_from": "Date is outside the supported range."})
            if any(bounds):
                attrs[prefix] = bounds
        return attrs


class DraftInput(serializers.Serializer):
    name = serializers.CharField(max_length=180)
    message_text = serializers.CharField(max_length=MAX_OUTREACH_TEMPLATE_CHARS, allow_blank=True, trim_whitespace=False)
    client_ids = serializers.ListField(child=serializers.IntegerField(min_value=1), max_length=MAX_RECIPIENTS)
    template = serializers.IntegerField(min_value=1, allow_null=True)
    revision = serializers.DateTimeField(required=False)


class LaunchInput(serializers.Serializer):
    revision = serializers.DateTimeField()
    eligible_ids = serializers.ListField(child=serializers.IntegerField(min_value=1), max_length=MAX_RECIPIENTS, allow_empty=False)
    audience_revision = serializers.RegexField(r"^[0-9a-f]{64}$")
    message_revision = serializers.RegexField(r"^[0-9a-f]{64}$")


class MessagePreviewInput(serializers.Serializer):
    client_ids = serializers.ListField(child=serializers.IntegerField(min_value=1), max_length=MAX_RECIPIENTS)
    recipient = serializers.IntegerField(min_value=1, allow_null=True)
    template = serializers.IntegerField(min_value=1, allow_null=True)
    message_text = serializers.CharField(max_length=MAX_OUTREACH_TEMPLATE_CHARS, allow_blank=True, trim_whitespace=False)


def contact_queryset(business, actor):
    clients = readable_queryset(Client.objects.filter(is_archived=False), actor=actor, business=business, resource=Resources.CLIENTS)
    branches = accessible_branches(actor, business)
    visits = Appointment.objects.filter(business=business, is_archived=False, client_id=OuterRef("pk"))
    if Branch.objects.filter(business=business).exclude(pk__in=branches).exists():
        visits = visits.filter(branch__in=branches)
        clients = clients.filter(Exists(visits))
    else:
        visits = visits.filter(Q(branch__in=branches) | Q(branch__isnull=True))
    return clients, visits


def limited_branch_businesses(businesses, actor):
    return [business.pk for business in businesses if Branch.objects.filter(business=business)
        .exclude(pk__in=accessible_branches(actor, business)).exists()]


def _recipient_number(client):
    number = normalize_phone(channel_recipient_id(client, WORKSPACE_CHANNEL))
    return number if 8 <= len(number) <= 15 else ""


def _refused_numbers(business, numbers):
    variants = numbers | {f"8{number[1:]}" for number in numbers if len(number) == 11 and number.startswith("7")}
    values = variants | {f"+{number}" for number in variants}
    refusals = OutreachConsent.objects.filter(business=business, client__business=business,
        channel=WORKSPACE_CHANNEL, status=OutreachConsent.Statuses.OPTED_OUT).filter(
        Q(client__normalized_phone__in=numbers, client__whatsapp_id="") | Q(client__whatsapp_id__in=values),
    ).select_related("client")
    return {_recipient_number(record.client) for record in refusals}


def _audience_rows(business, clients):
    refused_clients = set(OutreachConsent.objects.filter(business=business, channel=WORKSPACE_CHANNEL,
        client_id__in=[client.pk for client in clients], status=OutreachConsent.Statuses.OPTED_OUT)
        .values_list("client_id", flat=True))
    refused = _refused_numbers(business, {_recipient_number(client) for client in clients} - {""})
    seen = set()
    rows = []
    for client in clients:
        number = _recipient_number(client)
        reason = ""
        if client.pk in refused_clients or number in refused:
            reason = "opted_out"
        elif not number:
            reason = "missing_number"
        elif number in seen:
            reason = "duplicate"
        else:
            seen.add(number)
        rows.append({"id": client.pk, "name": client.full_name,
            "branch": getattr(client, "workspace_branch", None), "reason": reason,
            "whatsapp_tail": number[-4:]})
    return rows


def _contact_selection(business, actor, ids):
    clients, _ = contact_queryset(business, actor)
    return list(clients.filter(pk__in=ids).order_by("pk"))


def _audience_revision(business, clients, rows):
    observed = tuple((client.pk, _recipient_number(client), row["reason"]) for client, row in zip(clients, rows, strict=True))
    return salted_hmac("outreach.service.audience", repr((business.pk, observed)), algorithm="sha256").hexdigest()


def _template(business, pk):
    if pk is None:
        return None
    return OutreachTemplate.objects.filter(pk=pk, business=business, channel=WORKSPACE_CHANNEL, is_active=True).first()


def _sender_readiness(business):
    from apps.notifications.delivery import _active_bot_channel

    channel = _active_bot_channel(business, WORKSPACE_CHANNEL)
    if channel is None:
        return None, "no_sender"
    if (channel.config_json or {}).get("provider_mode") != "meta_cloud":
        return None, "unsupported_sender"
    if not str(_sender_identifier(channel) or "").strip() or not _sender_phone(channel):
        return channel, "no_sender_number"
    if issue := whatsapp_access_token_issue(channel):
        return channel, f"{issue}_sender_credentials"
    if not settings.WHATSAPP_ENABLED:
        return channel, "delivery_disabled"
    return channel, None


def _sender_identifier(channel):
    return (channel.config_json or {}).get("phone_number_id") or channel.external_id


def _sender_phone(channel):
    display_phone = (channel.config_json or {}).get("display_phone_number")
    number = re.sub(r"[^0-9]", "", display_phone) if isinstance(display_phone, str) else ""
    return f"+{number}" if 8 <= len(number) <= 15 else ""


def _sender_revision(channel):
    return salted_hmac("outreach.service.sender", repr(
        (channel.pk, _sender_identifier(channel), _sender_phone(channel))
    ), algorithm="sha256").hexdigest()


def _approved_template(channel, name, language, body):
    if not channel or not name or not language:
        return False
    sender_id = _sender_identifier(channel)
    policy = settings.OUTREACH_SERVICE_WHATSAPP_TEMPLATES
    sender = policy.get(str(sender_id), {}) if sender_id and isinstance(policy, dict) else {}
    approved = sender.get(name, {}) if isinstance(sender, dict) else {}
    trusted_body = approved.get(language) if isinstance(approved, dict) else None
    try:
        return isinstance(trusted_body, str) and trusted_body == body and template_variables(body) <= {"client_name"}
    except ValueError:
        return False


def _template_matches_sender(channel, template):
    return bool(template and template.is_approved and _approved_template(
        channel, template.external_template_name, template.language_code, template.body,
    ))


def choices(business, actor):
    assert_can(actor, business, Resources.CLIENTS, Actions.VIEW)
    segments = Segment.objects.filter(business=business, entity_type=Segment.EntityTypes.CLIENT,
        is_active=True).exclude(filters__field=SegmentFilter.Fields.NOTES)
    return {
        "branches": list(accessible_branches(actor, business).order_by("name", "pk").values("id", "name")),
        "tags": list(Tag.objects.filter(business=business).order_by("name", "pk").values("id", "name")),
        "segments": list(segments.order_by("name", "pk").values("id", "name")),
        "templates": list(OutreachTemplate.objects.filter(business=business, channel=WORKSPACE_CHANNEL, is_active=True)
            .order_by("name", "pk").values("id", "name", "body", "language_code")),
    }


def visible_draft_ids(campaign, actor):
    if campaign.workspace is None:
        return None
    return [client.pk for client in _contact_selection(campaign.business, actor, campaign.workspace["client_ids"])]


def audience(business, actor, data):
    assert_can(actor, business, Resources.CLIENTS, Actions.VIEW)
    clients, visits = contact_queryset(business, actor)
    clients = filter_by_history(clients, visits, business=business, actor=actor, filters=data)
    if "client" in data:
        clients = clients.filter(pk=data["client"])
    if "source" in data:
        clients = clients.filter(source=data["source"])
    if "branch" in data:
        assert_can(actor, business, Resources.APPOINTMENTS, Actions.VIEW)
        if not accessible_branches(actor, business).filter(pk=data["branch"]).exists():
            raise ValidationError({"branch": "Select an accessible branch."})
        visits = visits.filter(branch_id=data["branch"])
        clients = clients.filter(Exists(visits))
    if "tag" in data:
        clients = client_workspace_filters(clients, {"tag": str(data["tag"])})
    if "segment" in data:
        segment = Segment.objects.filter(pk=data["segment"], business=business, entity_type=Segment.EntityTypes.CLIENT,
            is_active=True).exclude(filters__field=SegmentFilter.Fields.NOTES).first()
        if segment is None:
            raise ValidationError({"segment": "Select an available segment."})
        clients = clients.filter(pk__in=evaluate_segment_queryset(segment).values("pk"))
    term = data["q"]
    if term:
        match = Q(full_name__icontains=term) | Q(phone__icontains=term)
        if number := normalize_phone(term):
            match |= Q(normalized_phone__contains=number)
        clients = clients.filter(match)
    visible_visits = readable_queryset(visits, actor=actor, business=business, resource=Resources.APPOINTMENTS).filter(branch__isnull=False)
    clients = clients.annotate(workspace_branch=Subquery(visible_visits.order_by("-start_at", "-pk").values("branch__name")[:1])).order_by("full_name", "pk")
    start = (data["page"] - 1) * 20
    page = list(clients[start:start + 21])
    requested = set(data["client_ids"])
    selected_clients = _contact_selection(business, actor, requested)
    # Selected contacts take priority even when filtered out of the visible page.
    visible = page[:20]
    rows = _audience_rows(business, selected_clients + [client for client in visible if client.pk not in requested])
    selected = rows[:len(selected_clients)]
    rows_by_id = {row["id"]: row for row in rows}
    template = _template(business, data.get("template"))
    sender, sender_issue = _sender_readiness(business)
    return {
        "clients": [{**rows_by_id[client.pk], "branch": client.workspace_branch, "source": client.source} for client in visible],
        "has_more": len(page) > 20,
        "selected": selected, "unavailable_ids": sorted(requested - {row["id"] for row in selected}),
        "audience_revision": _audience_revision(business, selected_clients, selected),
        "limit": MAX_RECIPIENTS, "channel_ready": sender_issue is None,
        "template_ready": _template_matches_sender(sender, template),
    }


def _check_revision(campaign, revision):
    if campaign.workspace is None or campaign.status != OutreachCampaign.Statuses.DRAFT:
        raise ValidationError({"campaign": "This campaign is no longer an editable draft."})
    if revision != campaign.updated_at:
        raise ValidationError({"revision": "This draft has changed. Reopen it before saving or sending."})


def _message_review(business, template_id, text, clients, rows, *, missing_contacts):
    channel, sender_issue = _sender_readiness(business)
    phone = _sender_phone(channel) if channel else ""
    template = _template(business, template_id)
    approved = _template_matches_sender(channel, template)
    message = template.body if template else text
    template_issue = None
    if template_id is None:
        template_issue = "no_template"
    elif template is None or text != message:
        template_issue = "template_changed"
    elif not template.is_approved or (channel and _sender_identifier(channel) and not approved):
        template_issue = "unapproved_template"
    elif not approved:
        template_issue = "template_waiting_for_sender"
    rendered = {}
    missing_names = 0
    invalid_text = False
    eligible = [client for client, row in zip(clients, rows, strict=True) if not row["reason"]]
    try:
        variables = template_variables(message)
        if variables - {"client_name"}:
            raise ValueError("Unsupported service campaign variable.")
        for client in eligible:
            if "client_name" in variables and not client.full_name.strip():
                missing_names += 1
            else:
                rendered[client.pk] = render_message(message, client)
    except ValueError:
        invalid_text = True
        rendered.clear()

    blockers = [issue for issue in (sender_issue, template_issue) if issue]
    blockers.extend(code for code, blocked in {
        "invalid_message": invalid_text or not message.strip(),
        "missing_name": missing_names > 0,
        "no_recipients": not eligible,
        "unavailable_contacts": missing_contacts,
    }.items() if blocked)
    audience_revision = _audience_revision(business, clients, rows)
    message_revision = None
    if not blockers:
        content = (business.pk, audience_revision, _sender_revision(channel), template.pk,
            template.external_template_name, template.language_code, message, tuple(rendered.items()))
        message_revision = salted_hmac("outreach.service.message", repr(content), algorithm="sha256").hexdigest()
    return {
        "sender": {"number": phone} if channel else None,
        "template": {"name": template.name, "code": template.external_template_name,
            "language": template.language_code, "approved": approved} if template else None,
        "readiness": {"sender_issue": sender_issue, "template_issue": template_issue},
        "blockers": blockers, "audience_revision": audience_revision, "message_revision": message_revision,
    }, rendered, channel, template


def message_preview(business, actor, data):
    assert_can(actor, business, Resources.CLIENTS, Actions.VIEW)
    requested = set(data["client_ids"])
    clients = _contact_selection(business, actor, requested)
    rows = _audience_rows(business, clients)
    recipient = next((row for row in rows if row["id"] == data["recipient"] and not row["reason"]), None)
    if data["recipient"] is not None and recipient is None:
        raise ValidationError({"recipient": "Select an eligible contact from the campaign audience."})
    review, rendered, _, _ = _message_review(
        business, data["template"], data["message_text"], clients, rows, missing_contacts=len(clients) != len(requested),
    )
    return {**review, "recipient": recipient, "message": rendered.get(data["recipient"])}


@transaction.atomic
def save_draft(business, actor, data, campaign=None):
    assert_can(actor, business, Resources.CLIENTS, Actions.VIEW)
    ids = sorted(set(data["client_ids"]))
    if len(_contact_selection(business, actor, ids)) != len(ids):
        raise ValidationError({"client_ids": "Some selected contacts are no longer available."})
    template = _template(business, data["template"])
    if data["template"] and template is None:
        raise ValidationError({"template": "Select a WhatsApp template from this business."})
    message = template.body if template else data["message_text"]
    if template and data["message_text"] != message:
        raise ValidationError({"template": "The template text has changed. Reload it before continuing."})
    try:
        if template_variables(message) - {"client_name"}:
            raise ValueError("Use only the client_name variable in service campaigns.")
    except ValueError as exc:
        raise ValidationError({"message_text": str(exc)}) from None
    if campaign:
        campaign = OutreachCampaign.objects.select_for_update().get(pk=campaign.pk)
        _check_revision(campaign, data.get("revision"))
    else:
        campaign = OutreachCampaign(business=business, created_by=actor, channel=WORKSPACE_CHANNEL,
            campaign_type=OutreachCampaign.CampaignTypes.SERVICE, audience_type=OutreachCampaign.AudienceTypes.MANUAL,
            batch_size=MAX_RECIPIENTS)
    campaign.require_opt_in = False
    campaign.name = data["name"]
    campaign.message_text = message
    campaign.template = template
    campaign.workspace = {"client_ids": ids}
    campaign.save()
    return campaign


@transaction.atomic
def launch_draft(campaign, actor, data):
    campaign = OutreachCampaign.objects.select_for_update().get(pk=campaign.pk)
    business = campaign.business
    assert_can(actor, business, Resources.CLIENTS, Actions.VIEW)
    expected_ids = sorted(set(data["eligible_ids"]))
    workspace = campaign.workspace or {}
    if (workspace.get("launch_revision") == data["revision"].isoformat()
            and workspace.get("launched_ids") == expected_ids and workspace.get("audience_revision") == data["audience_revision"]
            and workspace.get("message_revision") == data["message_revision"]):
        return {"notifications": len(expected_ids), "replayed": True}
    _check_revision(campaign, data["revision"])
    ids = campaign.workspace["client_ids"]
    clients = _contact_selection(business, actor, ids)
    rows = _audience_rows(business, clients)
    eligible = [row["id"] for row in rows if not row["reason"]]
    if (len(clients) != len(ids) or not eligible or eligible != expected_ids
            or not constant_time_compare(_audience_revision(business, clients, rows), data["audience_revision"])):
        raise ValidationError({"client_ids": "The audience has changed. Review the current recipients."})
    review, rendered, channel, template = _message_review(
        business, campaign.template_id, campaign.message_text, clients, rows, missing_contacts=False,
    )
    if not review["message_revision"] or not constant_time_compare(review["message_revision"], data["message_revision"]):
        raise ValidationError({"message_revision": "The WhatsApp sender, template or message changed. Review it again."})
    campaign.whatsapp_template_name = template.external_template_name
    campaign.whatsapp_template_language = template.language_code
    campaign.whatsapp_template_status = OutreachCampaign.TemplateStatuses.APPROVED
    # Earlier drafts can be confirmed without being saved again.
    campaign.require_opt_in = False
    campaign.workspace = {**campaign.workspace, "sender": channel.pk, "sender_revision": _sender_revision(channel),
        "launch_revision": data["revision"].isoformat(), "launched_ids": eligible, "audience_revision": data["audience_revision"],
        "message_revision": data["message_revision"]}
    campaign.save(update_fields=["workspace", "whatsapp_template_name", "whatsapp_template_language",
        "whatsapp_template_status", "require_opt_in"])
    prepare_campaign_recipients(campaign, client_ids=eligible)
    queued = campaign.recipients.filter(status=OutreachRecipient.Statuses.QUEUED)
    if dict(queued.values_list("client_id", "personalized_text")) != rendered:
        raise ValidationError({"message_revision": "The audience or personalized text changed. Review it again."})
    return {**launch_campaign(campaign), "replayed": False}


def workspace_delivery_target(recipient, channel):
    campaign = recipient.campaign
    committed = normalize_phone(recipient.recipient_id)
    current = _recipient_number(recipient.client)
    if not current or current != committed or recipient.client.is_archived or current in _refused_numbers(campaign.business, {current}):
        return ""
    if not channel or channel.pk != campaign.workspace.get("sender") or (channel.config_json or {}).get("provider_mode") != "meta_cloud":
        return ""
    if not _approved_template(channel, campaign.whatsapp_template_name, campaign.whatsapp_template_language, campaign.message_text):
        return ""
    if campaign.workspace.get("sender_revision") and campaign.workspace["sender_revision"] != _sender_revision(channel):
        return ""
    return current


def workspace_delivery_parameters(recipient):
    campaign = recipient.campaign
    if render_message(campaign.message_text, recipient.client) != recipient.personalized_text:
        return None
    return [recipient.client.full_name for _ in template_parameter_order(campaign.message_text)]
