from django.db.models import CharField, OuterRef, Prefetch, Q, Subquery
from django.db.models.functions import Cast
from rest_framework.exceptions import PermissionDenied

from apps.activities.models import ActivityEvent, Note, TaggedObject
from apps.activities.serializers import ActivityEventSerializer, AttributedActivityEventSerializer, NoteSerializer, TaggedObjectSerializer
from apps.activities.timeline_queries import with_timeline_actor_membership
from apps.bots.models import BotConversation, BotMessage
from apps.businesses.access import Actions, Resources, can
from apps.businesses.models import RolePermission
from apps.clients.models import Client
from apps.clients.serializers import ClientSerializer
from apps.clients.selectors import annotate_client_list_queryset
from apps.conversations.inbox_serializers import InboxConversationSerializer
from apps.core.models import AuditLog, CustomFieldDefinition, CustomFieldValue
from apps.core.models import FileAttachment
from apps.core.crm_read_scope import readable_link, readable_queryset, scope_entity_records
from apps.core.custom_fields import custom_field_role_allowed
from apps.core.serializers import CustomFieldDefinitionSerializer, CustomFieldValueSerializer, FileAttachmentSerializer
from apps.crm.models import Deal
from apps.crm.serializers import DealListSerializer
from apps.leads.models import Lead
from apps.leads.serializers import LeadListSerializer
from apps.outreach.models import OutreachConsent
from apps.scheduling.models import Appointment
from apps.scheduling.serializers import AppointmentSerializer
from apps.tasks.models import Task
from apps.tasks.serializers import TaskSerializer

RELATED_LIMIT = 25
TIMELINE_LIMIT = 50
NOTES_LIMIT = 50


class CrmCardConversationSerializer(InboxConversationSerializer):
    class Meta(InboxConversationSerializer.Meta):
        fields = [
            "id", "business", "channel", "client", "lead", "deal", "status",
            "unread_count", "last_message_at", "last_message", "updated_at",
        ]

    def to_representation(self, instance):
        # Apply Inbox's current linked-entity permissions before projecting the
        # card preview; full metadata and handoff state belong to the Inbox API.
        data = super().to_representation(instance)
        return {field: data[field] for field in self.Meta.fields}


ACTION_DEFINITIONS = {
    "client": {
        "create_lead": (Resources.LEADS, Actions.CREATE),
        "create_deal": (Resources.DEALS, Actions.CREATE),
        "create_appointment": (Resources.APPOINTMENTS, Actions.CREATE),
        "create_task": (Resources.TASKS, Actions.CREATE),
        "add_note": (Resources.CLIENTS, Actions.UPDATE),
        "merge": (Resources.CLIENTS, Actions.DELETE),
    },
    "lead": {
        "take": (Resources.LEADS, Actions.UPDATE),
        "contacted": (Resources.LEADS, Actions.UPDATE),
        "create_deal": (Resources.DEALS, Actions.CREATE),
        "create_appointment": (Resources.APPOINTMENTS, Actions.CREATE),
        "close": (Resources.LEADS, Actions.UPDATE),
        "lost": (Resources.LEADS, Actions.UPDATE),
        "reopen": (Resources.LEADS, Actions.UPDATE),
        "assign": (Resources.LEADS, Actions.UPDATE),
        "add_note": (Resources.LEADS, Actions.UPDATE),
        "create_task": (Resources.TASKS, Actions.CREATE),
    },
    "deal": {
        "create_task": (Resources.TASKS, Actions.CREATE),
        "create_appointment": (Resources.APPOINTMENTS, Actions.CREATE),
        "add_note": (Resources.DEALS, Actions.UPDATE),
        "won": (Resources.DEALS, Actions.UPDATE),
        "lost": (Resources.DEALS, Actions.UPDATE),
        "reopen": (Resources.DEALS, Actions.UPDATE),
    },
    "appointment": {
        "add_note": (Resources.APPOINTMENTS, Actions.UPDATE),
        "confirm": (Resources.APPOINTMENTS, Actions.UPDATE),
        "cancel": (Resources.APPOINTMENTS, Actions.CANCEL),
        "reschedule": (Resources.APPOINTMENTS, Actions.RESCHEDULE),
        "complete": (Resources.APPOINTMENTS, Actions.UPDATE),
        "no_show": (Resources.APPOINTMENTS, Actions.UPDATE),
        "repeat": (Resources.APPOINTMENTS, Actions.CREATE),
    },
}

REASON_ACTIONS = {"lost", "cancel", "no_show"}
CONFIRM_ACTIONS = {"close", "won", "reopen", "complete"}
DESTRUCTIVE_ACTIONS = {"merge"}


def _empty_q():
    return Q(pk__in=[])


def _or_queries(queries):
    query = _empty_q()
    for item in queries:
        query |= item
    return query


def _entity_query(entity_refs):
    grouped_ids = {}
    for entity_type, entity_id in entity_refs:
        if not entity_id:
            continue
        grouped_ids.setdefault(entity_type, []).append(str(entity_id))
    queries = [
        Q(
            entity_type__in=[entity_type, entity_type.lower()],
            entity_id__in=entity_ids,
        )
        for entity_type, entity_ids in grouped_ids.items()
    ]
    return _or_queries(queries)


def _related_entity_query(entity_refs, related_querysets):
    queries = [_entity_query(entity_refs)]
    for entity_type, queryset in related_querysets:
        related_ids = (
            queryset.order_by()
            .annotate(entity_id_text=Cast("id", output_field=CharField()))
            .values("entity_id_text")
        )
        queries.append(
            Q(
                entity_type__in=[entity_type, entity_type.lower()],
                entity_id__in=Subquery(related_ids),
            )
        )
    return _or_queries(queries)


def _custom_field_entity(client=None, lead=None, deal=None, appointment=None):
    if appointment is not None:
        return "appointment", appointment.id
    if deal is not None:
        return "deal", deal.id
    if lead is not None:
        return "lead", lead.id
    if client is not None:
        return "client", client.id
    return "", ""


def _custom_field_payload(business, *, actor, client=None, lead=None, deal=None, appointment=None):
    entity_type, entity_id = _custom_field_entity(client=client, lead=lead, deal=deal, appointment=appointment)
    if not entity_type or not entity_id or not can(actor, business, Resources.SETTINGS, Actions.VIEW).allowed:
        return []
    entity = appointment or deal or lead or client
    resource = {"client": Resources.CLIENTS, "lead": Resources.LEADS,
                "deal": Resources.DEALS, "appointment": Resources.APPOINTMENTS}[entity_type]
    editable = can(actor, business, resource, Actions.UPDATE, obj=entity).allowed
    definitions = [
        definition for definition in CustomFieldDefinition.objects.filter(
            business=business, entity_type=entity_type, is_active=True,
        ).select_related("business")
        if custom_field_role_allowed(definition, actor, "view")
    ]
    values = {
        value.definition_id: value
        for value in CustomFieldValue.objects.filter(
            business=business,
            entity_type=entity_type,
            entity_id=str(entity_id),
            definition__in=definitions,
        )
    }
    return [
        {
            "definition": CustomFieldDefinitionSerializer(definition).data,
            "value": CustomFieldValueSerializer(values[definition.id]).data if definition.id in values else None,
            "can_edit": editable and custom_field_role_allowed(definition, actor, "edit"),
        }
        for definition in definitions
    ]


def _primary_entity_payload(*, client=None, lead=None, deal=None, appointment=None):
    if appointment is not None:
        return {"type": "appointment", "id": appointment.id}
    if deal is not None:
        return {"type": "deal", "id": deal.id}
    if lead is not None:
        return {"type": "lead", "id": lead.id}
    if client is not None:
        return {"type": "client", "id": client.id}
    return None


def _primary_entity_context(*, client=None, lead=None, deal=None, appointment=None):
    if appointment is not None:
        return "appointment", appointment
    if deal is not None:
        return "deal", deal
    if lead is not None:
        return "lead", lead
    if client is not None:
        return "client", client
    return "", None


def _lead_actions(lead, deals):
    if lead is None:
        return []
    actions = []
    if lead.status != Lead.Statuses.IN_PROGRESS:
        actions.append("take")
    if lead.status != Lead.Statuses.CONTACTED:
        actions.append("contacted")
    if not deals.filter(is_archived=False).exists():
        actions.append("create_deal")
    if lead.status not in [Lead.Statuses.CLOSED, Lead.Statuses.LOST]:
        actions.extend(["create_appointment", "close", "lost"])
    if lead.status in [Lead.Statuses.CLOSED, Lead.Statuses.LOST]:
        actions.append("reopen")
    actions.extend(["assign", "add_note", "create_task"])
    return actions


def _deal_actions(deal):
    if deal is None:
        return []
    actions = ["create_task", "create_appointment", "add_note"]
    if deal.status != Deal.Statuses.WON:
        actions.append("won")
    if deal.status != Deal.Statuses.LOST:
        actions.append("lost")
    if deal.status != Deal.Statuses.OPEN:
        actions.append("reopen")
    return actions


def _appointment_actions(appointment):
    if appointment is None:
        return []
    actions = ["add_note"]
    if appointment.status in [Appointment.Statuses.CREATED, Appointment.Statuses.RESCHEDULED]:
        actions.extend(["confirm", "complete", "cancel", "no_show", "reschedule"])
    if appointment.status == Appointment.Statuses.CONFIRMED:
        actions.extend(["complete", "cancel", "no_show", "reschedule"])
    if appointment.status in [Appointment.Statuses.CANCELLED, Appointment.Statuses.COMPLETED, Appointment.Statuses.NO_SHOW]:
        actions.append("repeat")
    return actions


def _client_actions(client):
    if client is None:
        return []
    return ["create_lead", "create_deal", "create_appointment", "create_task", "add_note", "merge"]


def _available_actions(*, client=None, lead=None, deal=None, appointment=None, deals=None):
    if appointment is not None:
        return _appointment_actions(appointment)
    if deal is not None:
        return _deal_actions(deal)
    if lead is not None:
        return _lead_actions(lead, deals or Deal.objects.none())
    if client is not None:
        return _client_actions(client)
    return []


def _action_confirmation(action_id):
    if action_id in REASON_ACTIONS:
        return "reason"
    if action_id in CONFIRM_ACTIONS or action_id in DESTRUCTIVE_ACTIONS:
        return "confirm"
    return "none"


def _available_action_details(action_ids, *, business, actor=None, entity_type="", entity=None):
    definitions = ACTION_DEFINITIONS.get(entity_type, {})
    details = []
    permission_cache = {}
    for action_id in action_ids:
        resource, permission_action = definitions.get(action_id, ("", ""))
        if resource and permission_action and actor is not None:
            permission_key = (resource, permission_action)
            permission = permission_cache.get(permission_key)
            if permission is None:
                permission = can(actor, business, resource, permission_action, obj=entity)
                permission_cache[permission_key] = permission
            allowed = permission.allowed
            scope = permission.scope
            reason = permission.reason
        else:
            allowed = True
            scope = RolePermission.Scopes.BUSINESS
            reason = ""
        details.append(
            {
                "id": action_id,
                "label_key": f"crm.actions.{action_id}",
                "resource": resource,
                "action": permission_action,
                "allowed": allowed,
                "scope": scope,
                "reason": reason,
                "requires_reason": action_id in REASON_ACTIONS,
                "destructive": action_id in DESTRUCTIVE_ACTIONS,
                "confirmation": _action_confirmation(action_id),
            }
        )
    return details


def _tags_payload(business, entity_query):
    if entity_query is None:
        return []
    tags = TaggedObject.objects.filter(business=business).select_related("tag").filter(entity_query).distinct()
    return TaggedObjectSerializer(tags, many=True).data


def _attachments_payload(business, entity_query):
    if entity_query is None:
        return []
    attachments = FileAttachment.objects.filter(business=business).filter(entity_query).distinct()
    return FileAttachmentSerializer(attachments, many=True).data


def _consent_summary_payload(business, client):
    if client is None:
        return []
    consents = {
        consent.channel: consent
        for consent in OutreachConsent.objects.filter(business=business, client=client)
    }
    rows = []
    for channel in OutreachConsent.Channels.values:
        consent = consents.get(channel)
        rows.append(
            {
                "channel": channel,
                "status": consent.status if consent else OutreachConsent.Statuses.UNKNOWN,
                "source": consent.source if consent else "",
                "note": consent.note if consent else "",
                "opted_in_at": consent.opted_in_at if consent else None,
                "opted_out_at": consent.opted_out_at if consent else None,
            }
        )
    return rows


def build_crm_card_payload(*, business, actor=None, client=None, lead=None, deal=None, appointment=None):
    if actor is None:
        raise PermissionDenied("An authenticated actor is required for CRM cards.")
    primary_type, primary_object = _primary_entity_context(client=client, lead=lead, deal=deal, appointment=appointment)
    resources = {"client": Resources.CLIENTS, "lead": Resources.LEADS, "deal": Resources.DEALS, "appointment": Resources.APPOINTMENTS}
    if primary_object is None or readable_link(primary_object, actor=actor, business=business, resource=resources[primary_type]) is None:
        raise PermissionDenied("CRM entity is outside your permitted scope.")
    if client is None and lead is not None:
        client = lead.client
    if client is None and deal is not None:
        client = deal.client
    if client is None and appointment is not None:
        client = appointment.client
    if lead is None and deal is not None:
        lead = deal.lead
    if lead is None and appointment is not None:
        lead = appointment.lead

    client = readable_link(client, actor=actor, business=business, resource=Resources.CLIENTS)
    lead = readable_link(lead, actor=actor, business=business, resource=Resources.LEADS)
    # Re-fetch the client projection below; incoming list annotations may contain
    # unrestricted next-task text and counters even when the client is visible.
    visible = {
        model: readable_queryset(model.objects.all(), actor=actor, business=business, resource=resource)
        for model, resource in (
            (Lead, Resources.LEADS), (Deal, Resources.DEALS),
            (Appointment, Resources.APPOINTMENTS), (Task, Resources.TASKS),
            (BotConversation, Resources.CONVERSATIONS),
        )
    }
    visible_tasks = visible[Task]

    entity_refs = []
    if client is not None:
        entity_refs.append(("Client", client.id))
    if lead is not None:
        entity_refs.append(("Lead", lead.id))
    if deal is not None:
        entity_refs.append(("Deal", deal.id))
    if appointment is not None:
        entity_refs.append(("Appointment", appointment.id))

    lead_filters = []
    if client is not None:
        lead_filters.append(Q(client=client))
    if lead is not None:
        lead_filters.append(Q(id=lead.id))

    deal_filters = []
    if client is not None:
        deal_filters.append(Q(client=client))
    if lead is not None:
        deal_filters.append(Q(lead=lead))
    if deal is not None:
        deal_filters.append(Q(id=deal.id))

    appointment_filters = []
    if client is not None:
        appointment_filters.append(Q(client=client))
    if lead is not None:
        appointment_filters.append(Q(lead=lead))
    if appointment is not None:
        appointment_filters.append(Q(id=appointment.id))

    task_filters = []
    if client is not None:
        task_filters.append(Q(client=client))
        task_filters.append(Q(conversation__client=client))
    if lead is not None:
        task_filters.append(Q(lead=lead))
        task_filters.append(Q(conversation__lead=lead))
    if deal is not None:
        task_filters.append(Q(deal=deal))
        task_filters.append(Q(conversation__deal=deal))
    if appointment is not None:
        task_filters.append(Q(appointment=appointment))

    conversation_filters = []
    if client is not None:
        conversation_filters.append(Q(client=client))
    if lead is not None:
        conversation_filters.append(Q(lead=lead))

    leads = Lead.objects.filter(business=business).select_related("business", "client", "service", "responsible_user").filter(_or_queries(lead_filters)).distinct().order_by("-updated_at")
    deals = (
        Deal.objects.filter(business=business)
        .select_related("business", "client", "lead", "pipeline", "stage", "owner")
        .prefetch_related(
            Prefetch(
                "tasks",
                queryset=(
                    visible_tasks.filter(is_archived=False)
                    .exclude(status__in=[Task.Statuses.DONE, Task.Statuses.CANCELLED])
                    .order_by("due_at", "-created_at")
                ),
                to_attr="open_tasks_for_list",
            )
        )
        .filter(_or_queries(deal_filters))
        .distinct()
        .order_by("-updated_at")
    )
    appointments = Appointment.objects.filter(business=business).select_related(
        "business", "client", "lead", "service", "resource", "responsible_user", "source_conversation",
        "second_resource", "second_room", "booking_assistant__user",
    ).filter(_or_queries(appointment_filters)).distinct().order_by("-start_at")
    tasks = (
        Task.objects.filter(business=business)
        .select_related(
            "business",
            "client",
            "lead",
            "lead__client",
            "deal",
            "appointment",
            "appointment__service",
            "conversation",
            "conversation__client",
            "assignee",
            "created_by",
        )
        .prefetch_related("watchers")
        .filter(_or_queries(task_filters))
        .distinct()
        .order_by("-updated_at")
    )
    latest_message = BotMessage.objects.filter(conversation_id=OuterRef("pk")).order_by(
        "-created_at",
        "-id",
    )
    conversations = (
        BotConversation.objects.filter(business=business)
        .select_related("business", "bot", "client", "lead", "deal", "assigned_to")
        .annotate(
            latest_message_id=Subquery(latest_message.values("id")[:1]),
            latest_message_direction=Subquery(latest_message.values("direction")[:1]),
            latest_message_sender_type=Subquery(latest_message.values("sender_type")[:1]),
            latest_message_text=Subquery(latest_message.values("text")[:1]),
            latest_message_status=Subquery(latest_message.values("status")[:1]),
            latest_message_created_at=Subquery(latest_message.values("created_at")[:1]),
        )
        .filter(_or_queries(conversation_filters))
        .distinct()
        .order_by("-updated_at")
    )

    leads = readable_queryset(leads, actor=actor, business=business, resource=Resources.LEADS)
    deals = readable_queryset(deals, actor=actor, business=business, resource=Resources.DEALS)
    appointments = readable_queryset(appointments, actor=actor, business=business, resource=Resources.APPOINTMENTS)
    tasks = tasks.filter(pk__in=visible_tasks.values("pk"))
    conversations = readable_queryset(conversations, actor=actor, business=business, resource=Resources.CONVERSATIONS)

    if primary_type == "appointment":
        leads = leads.filter(pk=lead.pk) if lead is not None else leads.none()
        deals = deals.filter(lead=lead) if lead is not None else deals.none()
        appointments = appointments.filter(pk=appointment.pk)
        tasks = tasks.filter(appointment=appointment)
        conversations = conversations.filter(pk=appointment.source_conversation_id)
        entity_refs = [("Appointment", appointment.pk)]

    related_entity_query = _related_entity_query(
        entity_refs,
        [
            ("Lead", leads),
            ("Deal", deals),
            ("Appointment", appointments),
            ("Task", tasks),
        ],
    )

    timeline_filters = []
    if client is not None and primary_type != "appointment":
        timeline_filters.append(Q(client=client))
    timeline_filters.append(related_entity_query)

    notes_filters = list(timeline_filters)

    timeline = ActivityEvent.objects.filter(business=business).select_related("client").filter(_or_queries(timeline_filters)).distinct().order_by("-created_at", "-pk")
    notes = Note.objects.filter(business=business).select_related("business", "client", "author").filter(_or_queries(notes_filters)).distinct().order_by("-created_at")

    timeline = scope_entity_records(timeline, actor=actor, business=business, visible=visible)
    timeline_serializer = ActivityEventSerializer
    if primary_type == "appointment" and business.business_type == "dentistry":
        timeline = with_timeline_actor_membership(timeline.select_related("actor"))
        timeline_serializer = AttributedActivityEventSerializer
    notes = scope_entity_records(notes, actor=actor, business=business, visible=visible)
    if client is not None:
        client = annotate_client_list_queryset(
            Client.objects.filter(business=business, pk=client.pk),
            related_querysets={"leads": visible[Lead], "deals": visible[Deal], "appointments": visible[Appointment], "tasks": visible_tasks, "conversations": visible[BotConversation]},
        ).first()

    primary_lead = lead or leads.first()
    # The prefetched task preview of the primary deal must be scoped too.
    primary_deal = deals.filter(pk=deal.pk).first() if deal is not None else deals.first()
    primary_appointment = appointment or appointments.first()
    related_counts = {
        "leads": leads.count(),
        "deals": deals.count(),
        "appointments": appointments.count(),
        "tasks": tasks.count(),
        "conversations": conversations.count(),
        "timeline": timeline.count(),
        "notes": notes.count(),
    }
    primary_entity = _primary_entity_payload(client=client, lead=lead, deal=deal, appointment=appointment)
    available_actions = _available_actions(client=client, lead=lead, deal=deal, appointment=appointment, deals=deals)
    action_entity_type, action_entity = _primary_entity_context(client=client, lead=lead, deal=deal, appointment=appointment)

    projection_context = {"actor": actor, "client_projection_businesses": {business.pk: business}, "client_projection_visibility": {}}
    creation_details = {}
    if timeline_serializer is AttributedActivityEventSerializer:
        projection_context["activity_actor_subject"] = ("Appointment", str(appointment.pk))
        # The timeline also includes staff-entered events. Creation attribution comes from the audit log.
        creation = with_timeline_actor_membership(AuditLog.objects.filter(
            business=business, entity_type="Appointment", entity_id=str(appointment.pk), action=AuditLog.Actions.CREATE,
        ).select_related("actor")).order_by("created_at", "pk").first()
        creation_details["appointment_creator_name"] = ""
        if creation and creation.actor and (creation.actor_id == business.owner_id or creation.actor_is_member):
            creation_details["appointment_creator_name"] = creation.actor.full_name or creation.actor.get_full_name()

    def serialize(serializer, instances, *, many=False):
        rows = list(instances) if many else [instances]
        for row in rows:
            if row is not None and row.business_id == business.pk:
                row._state.fields_cache["business"] = business
        return serializer(rows if many else instances, many=many, context=dict(projection_context)).data

    return {
        "primary_entity": primary_entity,
        "available_actions": available_actions,
        "available_action_details": _available_action_details(
            available_actions,
            business=business,
            actor=actor,
            entity_type=action_entity_type,
            entity=action_entity,
        ),
        "meta": {
            "related_counts": related_counts,
            "limits": {
                "related": RELATED_LIMIT,
                "timeline": TIMELINE_LIMIT,
                "notes": NOTES_LIMIT,
            },
            "has_more": {
                "leads": related_counts["leads"] > RELATED_LIMIT,
                "deals": related_counts["deals"] > RELATED_LIMIT,
                "appointments": related_counts["appointments"] > RELATED_LIMIT,
                "tasks": related_counts["tasks"] > RELATED_LIMIT,
                "conversations": related_counts["conversations"] > RELATED_LIMIT,
                "timeline": related_counts["timeline"] > TIMELINE_LIMIT,
                "notes": related_counts["notes"] > NOTES_LIMIT,
            },
        },
        "client": serialize(ClientSerializer, client) if client is not None else None,
        "lead": serialize(LeadListSerializer, primary_lead) if primary_lead is not None else None,
        "deal": serialize(DealListSerializer, primary_deal) if primary_deal is not None else None,
        "appointment": serialize(AppointmentSerializer, primary_appointment) if primary_appointment is not None else None,
        **creation_details,
        "leads": serialize(LeadListSerializer, leads[:RELATED_LIMIT], many=True),
        "deals": serialize(DealListSerializer, deals[:RELATED_LIMIT], many=True),
        "appointments": serialize(AppointmentSerializer, appointments[:RELATED_LIMIT], many=True),
        "tasks": serialize(TaskSerializer, tasks[:RELATED_LIMIT], many=True),
        "conversations": serialize(CrmCardConversationSerializer, conversations[:RELATED_LIMIT], many=True),
        "timeline": serialize(timeline_serializer, timeline[:TIMELINE_LIMIT], many=True),
        "notes": serialize(NoteSerializer, notes[:NOTES_LIMIT], many=True),
        "tags": _tags_payload(business, related_entity_query),
        "attachments": _attachments_payload(business, related_entity_query),
        "consents": _consent_summary_payload(business, client),
        "custom_fields": _custom_field_payload(
            business,
            actor=actor,
            client=client,
            lead=lead,
            deal=deal,
            appointment=appointment,
        ),
    }


def client_crm_card(client: Client, *, actor=None):
    return build_crm_card_payload(business=client.business, actor=actor, client=client)


def lead_crm_card(lead: Lead, *, actor=None):
    return build_crm_card_payload(business=lead.business, actor=actor, lead=lead)


def deal_crm_card(deal: Deal, *, actor=None):
    return build_crm_card_payload(business=deal.business, actor=actor, deal=deal)


def appointment_crm_card(appointment: Appointment, *, actor=None):
    payload = build_crm_card_payload(business=appointment.business, actor=actor, appointment=appointment)
    from apps.scheduling.plan_selectors import readable_plans
    plan_id = readable_plans(business=appointment.business, actor=actor).filter(
        steps__appointment=appointment).values_list("pk", flat=True).first()
    if payload.get("appointment") is not None:
        payload["appointment"]["visit_plan"] = plan_id
    return payload
