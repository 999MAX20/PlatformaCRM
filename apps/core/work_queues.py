from django.db.models import BooleanField, Count, Exists, OuterRef, Q, Value
from django.utils import timezone

from apps.bots.models import BotConversation
from apps.businesses.access import employee_scope, Actions, Resources, can, scope_queryset, user_scope_for
from apps.businesses.capabilities import is_module_enabled
from apps.businesses.models import BusinessMember, RolePermission
from apps.crm.models import Deal
from apps.leads.models import Lead
from apps.scheduling.models import Appointment
from apps.tasks.escalation import task_overdue_escalation
from apps.tasks.models import Task
from apps.core.operational_dashboard import operational_summary, attention_preview
from apps.core.crm_read_scope import readable_queryset
from apps.clients.models import Client
from apps.crm.field_policy import deal_amount_visible


OPEN_TASK_STATUSES = [Task.Statuses.OPEN, Task.Statuses.IN_PROGRESS, Task.Statuses.WAITING]
OPEN_LEAD_STATUSES = [Lead.Statuses.NEW, Lead.Statuses.CONTACTED, Lead.Statuses.IN_PROGRESS]
UNREAD_RESPONSE_SLA_MINUTES = 30
HANDOFF_RESPONSE_SLA_MINUTES = 15


def deal_sla_overdue(deal, *, now=None):
    now = now or timezone.now()
    if not deal.stage or not deal.stage.sla_minutes or not deal.stage_entered_at:
        return False
    return now > deal.stage_entered_at + timezone.timedelta(minutes=deal.stage.sla_minutes)


def deal_risk(deal, *, next_task=None, now=None):
    now = now or timezone.now()
    if deal_sla_overdue(deal, now=now):
        return "high", 86
    if deal.expected_close_at and deal.expected_close_at < now.date():
        return "high", 78
    if deal.status == Deal.Statuses.OPEN and next_task is None and not deal.next_action_at:
        return "medium", 62
    return "low", 24 if deal.status == Deal.Statuses.OPEN else 12


def build_work_queues(*, business, user=None, limit=10, now=None, workflow="legacy"):
    now = now or timezone.now()
    limit = max(1, min(int(limit or 10), 50))

    task_scope, lead_scope, deal_scope, appointment_scope, conversation_scope = _scoped_work_querysets(
        business=business,
        user=user,
    )
    # Evaluate linked-client visibility in SQL, using the same current read policy.
    readable_clients = readable_queryset(Client.objects.all(), actor=user, business=business, resource=Resources.CLIENTS)
    def with_client_visibility(queryset):
        return queryset.select_related("client").annotate(
            _queue_client_visible=Exists(readable_clients.filter(pk=OuterRef("client_id"))),
        )
    task_scope, lead_scope, deal_scope, appointment_scope, conversation_scope = (
        with_client_visibility(queryset)
        for queryset in (task_scope, lead_scope, deal_scope, appointment_scope, conversation_scope)
    )
    deal_scope = deal_scope.annotate(_queue_amount_visible=Value(deal_amount_visible(user, business), output_field=BooleanField()))
    record_first = workflow == "appointments"
    if record_first:
        lead_scope, deal_scope = lead_scope.none(), deal_scope.none()
    overdue_tasks = overdue_tasks_queryset(queryset=task_scope, now=now)
    stale_leads = stale_leads_queryset(queryset=lead_scope, now=now)
    open_deals = deal_scope.filter(status=Deal.Statuses.OPEN).select_related("client", "stage", "owner")
    sla_overdue_deals = sla_overdue_deals_queryset(open_deals, now=now)
    no_next_action_deals = no_next_action_deals_queryset(open_deals)
    upcoming_appointments = upcoming_appointments_queryset(queryset=appointment_scope, now=now)
    appointment_confirmations = appointment_confirmations_queryset(queryset=appointment_scope, now=now)
    pending_results = appointment_scope.none()
    if record_first:
        planned = appointment_scope.filter(status__in=("created", "confirmed", "rescheduled"))
        upcoming_appointments = planned.filter(start_at__gte=now, start_at__lte=now + timezone.timedelta(hours=24)).order_by("start_at", "pk")
        appointment_confirmations = planned.exclude(status="confirmed").filter(start_at__gte=now)
        pending_results = planned.filter(end_at__lte=now).order_by("end_at", "pk")
    unread_conversations = unread_conversations_queryset(queryset=conversation_scope)
    handoff_conversations = handoff_conversations_queryset(queryset=conversation_scope)
    unread_sla_overdue_conversations = unread_sla_overdue_conversations_queryset(queryset=conversation_scope, now=now)
    handoff_sla_overdue_conversations = overdue_handoff_conversations_queryset(queryset=conversation_scope, now=now)

    unassigned_tasks = task_scope.filter(assignee__isnull=True).order_by("due_at", "-priority")
    own_tasks = task_scope.filter(assignee=user).order_by("due_at", "-priority") if user else task_scope.none()
    team_tasks = task_scope.exclude(assignee__isnull=True).exclude(assignee=user).order_by("due_at", "-priority") if user else task_scope.none()
    unassigned_leads = lead_scope.filter(responsible_user__isnull=True).order_by("created_at")
    own_leads = lead_scope.filter(responsible_user=user).order_by("updated_at") if user else lead_scope.none()
    team_leads = lead_scope.exclude(responsible_user__isnull=True).exclude(responsible_user=user).order_by("updated_at") if user else lead_scope.none()
    unassigned_deals = open_deals.filter(owner__isnull=True).order_by("created_at")
    own_deals = open_deals.filter(owner=user).order_by("updated_at") if user else open_deals.none()
    team_deals = open_deals.exclude(owner__isnull=True).exclude(owner=user).order_by("updated_at") if user else open_deals.none()
    unassigned_conversations = conversation_scope.filter(
        assigned_to__isnull=True,
        status=BotConversation.Statuses.OPEN,
    ).order_by("-last_message_at", "-updated_at")
    own_conversations = conversation_scope.filter(
        assigned_to=user,
        status=BotConversation.Statuses.OPEN,
    ).order_by("-last_message_at", "-updated_at") if user else conversation_scope.none()
    team_conversations = conversation_scope.filter(status=BotConversation.Statuses.OPEN).exclude(
        assigned_to__isnull=True
    ).exclude(assigned_to=user).order_by("-last_message_at", "-updated_at") if user else conversation_scope.none()

    queues = {
        "overdue_tasks": [_task_item(task, now=now, user=user) for task in overdue_tasks.order_by("due_at", "pk")[:limit]],
        "stale_leads": [_lead_item(lead, now=now, user=user) for lead in stale_leads.order_by("updated_at", "pk")[:limit]],
        "sla_overdue_deals": [_deal_item(deal, now=now, reason="sla_overdue", user=user) for deal in sla_overdue_deals.order_by("stage_entered_at", "pk")[:limit]],
        "no_next_action_deals": [_deal_item(deal, now=now, reason="no_next_action", user=user) for deal in no_next_action_deals.order_by("updated_at", "pk")[:limit]],
        "upcoming_appointments": [_appointment_item(appointment, user=user) for appointment in upcoming_appointments[:limit]],
        "appointment_confirmations": [_appointment_item(appointment, user=user) for appointment in appointment_confirmations.order_by("start_at", "pk")[:limit]],
        "unread_conversations": [_conversation_item(conversation, reason="unread", now=now, user=user) for conversation in unread_conversations[:limit]],
        "handoff_conversations": [_conversation_item(conversation, reason="handoff_required", now=now, user=user) for conversation in handoff_conversations[:limit]],
        "unread_sla_overdue_conversations": [
            _conversation_item(conversation, reason="unread_sla_overdue", now=now, user=user) for conversation in unread_sla_overdue_conversations[:limit]
        ],
        "handoff_sla_overdue_conversations": [
            _conversation_item(conversation, reason="handoff_sla_overdue", now=now, user=user) for conversation in handoff_sla_overdue_conversations[:limit]
        ],
        "unassigned_tasks": [_task_item(task, now=now, user=user) for task in unassigned_tasks[:limit]],
        "own_tasks": [_task_item(task, now=now, user=user) for task in own_tasks[:limit]],
        "team_tasks": [_task_item(task, now=now, user=user) for task in team_tasks[:limit]],
        "unassigned_leads": [_lead_item(lead, now=now, user=user) for lead in unassigned_leads[:limit]],
        "own_leads": [_lead_item(lead, now=now, user=user) for lead in own_leads[:limit]],
        "team_leads": [_lead_item(lead, now=now, user=user) for lead in team_leads[:limit]],
        "unassigned_deals": [_deal_item(deal, now=now, reason="unassigned", user=user) for deal in unassigned_deals[:limit]],
        "own_deals": [_deal_item(deal, now=now, reason="assigned_to_me", user=user) for deal in own_deals[:limit]],
        "team_deals": [_deal_item(deal, now=now, reason="team", user=user) for deal in team_deals[:limit]],
        "unassigned_conversations": [
            _conversation_item(conversation, reason="unassigned", now=now, user=user) for conversation in unassigned_conversations[:limit]
        ],
        "own_conversations": [
            _conversation_item(conversation, reason="assigned_to_me", now=now, user=user) for conversation in own_conversations[:limit]
        ],
        "team_conversations": [
            _conversation_item(conversation, reason="team", now=now, user=user) for conversation in team_conversations[:limit]
        ],
    }
    summary = _work_queue_summary(
        task_scope=task_scope,
        lead_scope=lead_scope,
        open_deals=open_deals,
        appointment_scope=appointment_scope,
        conversation_scope=conversation_scope,
        sla_overdue_deals=sla_overdue_deals,
        no_next_action_deals=no_next_action_deals,
        user=user,
        now=now,
    )
    operational = operational_summary(
        business=business, appointment_scope=appointment_scope,
        conversation_scope=conversation_scope, open_deals=open_deals,
        sla_deals=sla_overdue_deals, no_action_deals=no_next_action_deals, now=now, record_first=record_first,
    )
    summary.update(operational["summary"])
    if record_first:
        summary["upcoming_appointments"] = upcoming_appointments.count()
        summary["appointment_confirmations"] = appointment_confirmations.count()
        summary["pending_results"] = pending_results.count()
        queues["pending_results"] = [{**_appointment_item(item, user=user), "reason": "pending_result"} for item in pending_results[:limit]]
    summary["total_attention"] = (
        summary["overdue_tasks"]
        + summary["stale_leads"]
        + summary["attention_deals"]
        + summary["appointment_confirmations"]
        + summary["waiting_conversations"]
        + summary.get("pending_results", 0)
    )
    # Each category contributes its earliest limit rows before global ordering.
    # Duplicates across categories retain their most urgent reason.
    candidates = [
        *queues["overdue_tasks"], *queues["stale_leads"], *queues["sla_overdue_deals"],
        *queues["no_next_action_deals"], *queues["appointment_confirmations"],
        *queues.get("pending_results", []),
        *[_conversation_item(item, reason="handoff_required" if item.handoff_required else "unread", now=now, user=user)
          for item in operational["waiting"].select_related("client").order_by("last_inbound_at", "pk")[:limit]],
    ]
    return {
        "business": business.id,
        "generated_at": now.isoformat(),
        "limit": limit,
        "day": operational["day"],
        "timezone": operational["timezone"],
        "available": {
            resource: not (record_first and resource in {"leads", "deals"}) and is_module_enabled(business, module) and (user is None or can(user, business, resource, Actions.VIEW).allowed)
            for resource, module in [("tasks", "tasks"), ("leads", "leads"), ("deals", "deals"),
                                     ("appointments", "appointments"), ("conversations", "inbox")]
        },
        "attention": attention_preview(candidates, limit=limit),
        "scope": {
            "tasks": user_scope_for(user, business, Resources.TASKS, Actions.VIEW) if user else RolePermission.Scopes.BUSINESS,
            "leads": user_scope_for(user, business, Resources.LEADS, Actions.VIEW) if user else RolePermission.Scopes.BUSINESS,
            "deals": user_scope_for(user, business, Resources.DEALS, Actions.VIEW) if user else RolePermission.Scopes.BUSINESS,
            "appointments": user_scope_for(user, business, Resources.APPOINTMENTS, Actions.VIEW) if user else RolePermission.Scopes.BUSINESS,
            "conversations": user_scope_for(user, business, Resources.CONVERSATIONS, Actions.VIEW) if user else RolePermission.Scopes.BUSINESS,
        },
        "summary": summary,
        "queues": queues,
    }


def _work_queue_summary(
    *,
    task_scope,
    lead_scope,
    open_deals,
    appointment_scope,
    conversation_scope,
    sla_overdue_deals,
    no_next_action_deals,
    user,
    now,
):
    empty = Q(pk__in=[])
    own_task = Q(assignee=user) if user else empty
    team_task = Q(assignee__isnull=False) & ~Q(assignee=user) if user else empty
    task_counts = task_scope.aggregate(
        overdue_tasks=Count(
            "id",
            filter=Q(due_at__lt=now)
            & (Q(snoozed_until__isnull=True) | Q(snoozed_until__lte=now)),
            distinct=True,
        ),
        unassigned_tasks=Count("id", filter=Q(assignee__isnull=True), distinct=True),
        own_tasks=Count("id", filter=own_task, distinct=True),
        team_tasks=Count("id", filter=team_task, distinct=True),
    )

    stale_before = now - timezone.timedelta(days=3)
    own_lead = Q(responsible_user=user) if user else empty
    team_lead = Q(responsible_user__isnull=False) & ~Q(responsible_user=user) if user else empty
    lead_counts = lead_scope.aggregate(
        stale_leads=Count(
            "id",
            filter=Q(status__in=OPEN_LEAD_STATUSES)
            & (Q(responsible_user__isnull=True) | Q(updated_at__lte=stale_before)),
            distinct=True,
        ),
        unassigned_leads=Count("id", filter=Q(responsible_user__isnull=True), distinct=True),
        own_leads=Count("id", filter=own_lead, distinct=True),
        team_leads=Count("id", filter=team_lead, distinct=True),
    )

    own_deal = Q(owner=user) if user else empty
    team_deal = Q(owner__isnull=False) & ~Q(owner=user) if user else empty
    deal_counts = open_deals.aggregate(
        unassigned_deals=Count("id", filter=Q(owner__isnull=True), distinct=True),
        own_deals=Count("id", filter=own_deal, distinct=True),
        team_deals=Count("id", filter=team_deal, distinct=True),
    )
    deal_counts.update(
        {
            "sla_overdue_deals": sla_overdue_deals.count(),
            "no_next_action_deals": no_next_action_deals.count(),
        }
    )

    appointment_counts = appointment_scope.aggregate(
        upcoming_appointments=Count(
            "id",
            filter=Q(
                status__in=[Appointment.Statuses.CREATED, Appointment.Statuses.CONFIRMED],
                start_at__gte=now,
                start_at__lte=now + timezone.timedelta(hours=24),
            ),
            distinct=True,
        ),
        appointment_confirmations=Count(
            "id",
            filter=Q(status=Appointment.Statuses.CREATED, start_at__gte=now),
            distinct=True,
        ),
    )

    open_conversation = Q(status=BotConversation.Statuses.OPEN)
    own_conversation = (
        open_conversation & Q(assigned_to=user)
        if user
        else empty
    )
    team_conversation = (
        open_conversation & Q(assigned_to__isnull=False) & ~Q(assigned_to=user)
        if user
        else empty
    )
    conversation_counts = conversation_scope.aggregate(
        unread_conversations=Count(
            "id",
            filter=open_conversation & Q(unread_count__gt=0),
            distinct=True,
        ),
        handoff_conversations=Count(
            "id",
            filter=open_conversation & Q(handoff_required=True),
            distinct=True,
        ),
        unread_sla_overdue_conversations=Count(
            "id",
            filter=(
                open_conversation
                & Q(unread_count__gt=0)
                & Q(
                    last_inbound_at__lt=now
                    - timezone.timedelta(minutes=UNREAD_RESPONSE_SLA_MINUTES)
                )
            ),
            distinct=True,
        ),
        handoff_sla_overdue_conversations=Count(
            "id",
            filter=(
                open_conversation
                & Q(handoff_required=True)
                & Q(
                    last_inbound_at__lt=now
                    - timezone.timedelta(minutes=HANDOFF_RESPONSE_SLA_MINUTES)
                )
            ),
            distinct=True,
        ),
        unassigned_conversations=Count(
            "id",
            filter=open_conversation & Q(assigned_to__isnull=True),
            distinct=True,
        ),
        own_conversations=Count("id", filter=own_conversation, distinct=True),
        team_conversations=Count("id", filter=team_conversation, distinct=True),
    )

    return {
        **task_counts,
        **lead_counts,
        **deal_counts,
        **appointment_counts,
        **conversation_counts,
    }


def _scoped_work_querysets(*, business, user):
    task_scope = _active_tasks().filter(business=business)
    lead_scope = Lead.objects.filter(business=business, is_archived=False)
    deal_scope = Deal.objects.filter(business=business, is_archived=False)
    appointment_scope = Appointment.objects.filter(business=business, is_archived=False)
    conversation_scope = BotConversation.objects.filter(business=business, is_archived=False)
    if not is_module_enabled(business, "tasks"):
        task_scope = task_scope.none()
    if not is_module_enabled(business, "leads"):
        lead_scope = lead_scope.none()
    if not is_module_enabled(business, "deals"):
        deal_scope = deal_scope.none()
    if not is_module_enabled(business, "appointments"):
        appointment_scope = appointment_scope.none()
    if not is_module_enabled(business, "inbox"):
        conversation_scope = conversation_scope.none()
    if user is None:
        return task_scope, lead_scope, deal_scope, appointment_scope, conversation_scope

    task_scope = scope_queryset(task_scope, user, business, Resources.TASKS)
    lead_scope = scope_queryset(lead_scope, user, business, Resources.LEADS)
    deal_scope = scope_queryset(deal_scope, user, business, Resources.DEALS)
    appointment_scope = scope_queryset(appointment_scope, user, business, Resources.APPOINTMENTS)
    conversation_scope = scope_queryset(conversation_scope, user, business, Resources.CONVERSATIONS)

    membership = business.members.filter(user=user, is_active=True).first()
    if business.owner_id == user.id or employee_scope(membership, Resources.OPERATIONS, "work_queue_unassigned") == "business":
        def with_unassigned(scoped, base, resource, module, field):
            if not is_module_enabled(business, module) or not can(user, business, resource, Actions.VIEW).allowed:
                return scoped.none()
            return base.filter(Q(id__in=scoped.values("id")) | Q(**{f"{field}__isnull": True}))

        task_scope = with_unassigned(task_scope, _active_tasks().filter(business=business), Resources.TASKS, "tasks", "assignee")
        lead_scope = with_unassigned(lead_scope, Lead.objects.filter(business=business, is_archived=False), Resources.LEADS, "leads", "responsible_user")
        deal_scope = with_unassigned(deal_scope, Deal.objects.filter(business=business, is_archived=False), Resources.DEALS, "deals", "owner")
        conversation_scope = with_unassigned(conversation_scope, BotConversation.objects.filter(business=business, is_archived=False), Resources.CONVERSATIONS, "inbox", "assigned_to")
    return task_scope, lead_scope, deal_scope, appointment_scope, conversation_scope


def _active_tasks():
    return Task.objects.filter(is_archived=False).exclude(status__in=[Task.Statuses.DONE, Task.Statuses.CANCELLED])


def overdue_tasks_queryset(*, business=None, queryset=None, now=None):
    now = now or timezone.now()
    queryset = queryset if queryset is not None else _active_tasks()
    queryset = _without_archived(queryset)
    if business is not None:
        queryset = queryset.filter(business=business)
    return (
        queryset.exclude(status__in=[Task.Statuses.DONE, Task.Statuses.CANCELLED])
        .filter(due_at__lt=now)
        .filter(Q(snoozed_until__isnull=True) | Q(snoozed_until__lte=now))
        .select_related("client", "lead", "deal", "appointment", "conversation", "assignee")
        .order_by("due_at", "-priority", "-created_at")
    )


def stale_leads_queryset(*, business=None, queryset=None, now=None):
    now = now or timezone.now()
    stale_before = now - timezone.timedelta(days=3)
    queryset = queryset if queryset is not None else Lead.objects.filter(is_archived=False)
    queryset = _without_archived(queryset)
    if business is not None:
        queryset = queryset.filter(business=business)
    return (
        queryset.filter(status__in=OPEN_LEAD_STATUSES)
        .filter(Q(responsible_user__isnull=True) | Q(updated_at__lte=stale_before))
        .select_related("client", "service", "responsible_user")
        .order_by("updated_at", "-created_at")
    )


def sla_overdue_deals_queryset(queryset, *, now=None):
    now = now or timezone.now()
    overdue_ids = []
    for deal in queryset.filter(stage__sla_minutes__isnull=False, stage_entered_at__isnull=False).select_related("stage"):
        if deal_sla_overdue(deal, now=now):
            overdue_ids.append(deal.id)
    return queryset.filter(id__in=overdue_ids).order_by("stage_entered_at", "-updated_at")


def no_next_action_deals_queryset(queryset):
    return (
        queryset.filter(next_action_at__isnull=True)
        .exclude(tasks__status__in=OPEN_TASK_STATUSES, tasks__is_archived=False)
        .distinct()
        .order_by("expected_close_at", "-updated_at")
    )


def upcoming_appointments_queryset(*, business=None, queryset=None, now=None):
    now = now or timezone.now()
    queryset = queryset if queryset is not None else Appointment.objects.filter(is_archived=False)
    queryset = _without_archived(queryset)
    if business is not None:
        queryset = queryset.filter(business=business)
    return (
        queryset.filter(
            status__in=[Appointment.Statuses.CREATED, Appointment.Statuses.CONFIRMED],
            start_at__gte=now,
            start_at__lte=now + timezone.timedelta(hours=24),
        )
        .select_related("client", "lead", "service", "resource")
        .order_by("start_at")
    )


def appointment_confirmations_queryset(*, business=None, queryset=None, now=None):
    now = now or timezone.now()
    queryset = queryset if queryset is not None else Appointment.objects.filter(is_archived=False)
    queryset = _without_archived(queryset)
    if business is not None:
        queryset = queryset.filter(business=business)
    return (
        queryset.filter(
            status=Appointment.Statuses.CREATED,
            start_at__gte=now,
        )
        .select_related("client", "lead", "service", "resource")
        .order_by("start_at")
    )


def unread_conversations_queryset(*, business=None, queryset=None):
    queryset = queryset if queryset is not None else BotConversation.objects.filter(is_archived=False)
    queryset = _without_archived(queryset)
    if business is not None:
        queryset = queryset.filter(business=business)
    return (
        queryset.filter(status=BotConversation.Statuses.OPEN, unread_count__gt=0)
        .select_related("client", "lead", "deal", "assigned_to", "bot")
        .order_by("-last_message_at", "-updated_at")
    )


def unread_sla_overdue_conversations_queryset(*, business=None, queryset=None, now=None, minutes=UNREAD_RESPONSE_SLA_MINUTES):
    now = now or timezone.now()
    return unread_conversations_queryset(business=business, queryset=queryset).filter(
        last_inbound_at__lt=now - timezone.timedelta(minutes=minutes)
    )


def handoff_conversations_queryset(*, business=None, queryset=None):
    queryset = queryset if queryset is not None else BotConversation.objects.filter(is_archived=False)
    queryset = _without_archived(queryset)
    if business is not None:
        queryset = queryset.filter(business=business)
    return (
        queryset.filter(status=BotConversation.Statuses.OPEN, handoff_required=True)
        .select_related("client", "lead", "deal", "assigned_to", "bot")
        .order_by("-last_inbound_at", "-updated_at")
    )


def overdue_handoff_conversations_queryset(*, business=None, queryset=None, now=None, minutes=HANDOFF_RESPONSE_SLA_MINUTES):
    now = now or timezone.now()
    return handoff_conversations_queryset(business=business, queryset=queryset).filter(
        last_inbound_at__lt=now - timezone.timedelta(minutes=minutes)
    )


def missed_chat_handoffs_queryset(*, business=None, queryset=None):
    return handoff_conversations_queryset(business=business, queryset=queryset).filter(
        assigned_to__isnull=False,
        last_outbound_at__isnull=True,
    )


def _task_item(task, *, now, user=None):
    escalation = task_overdue_escalation(task, now=now)
    return {
        "type": "task",
        "id": task.id,
        "title": task.title,
        "priority": task.priority,
        "due_at": task.due_at.isoformat() if task.due_at else None,
        "client_id": task.client_id if task._queue_client_visible else None,
        "lead_id": task.lead_id,
        "deal_id": task.deal_id,
        "appointment_id": task.appointment_id,
        "conversation_id": task.conversation_id,
        "assignee_id": task.assignee_id,
        "overdue_minutes": escalation["overdue_minutes"],
        "escalation_level": escalation["escalation_level"],
        "escalation_reason": escalation["escalation_reason"],
        "href": f"/app/tasks?task={task.id}",
    }


def _lead_item(lead, *, now, user=None):
    return {
        "type": "lead",
        "id": lead.id,
        "title": lead.client.full_name if lead._queue_client_visible else f"Lead #{lead.id}",
        "status": lead.status,
        "source": lead.source,
        "client_id": lead.client_id if lead._queue_client_visible else None,
        "responsible_user_id": lead.responsible_user_id,
        "age_hours": _hours_since(lead.updated_at, now=now),
        "attention_at": lead.updated_at.isoformat(),
        "href": f"/app/leads?lead={lead.id}",
    }


def _deal_item(deal, *, now, reason, user=None):
    risk_level, risk_percent = deal_risk(deal, now=now)
    amounts_visible = deal._queue_amount_visible
    return {
        "type": "deal",
        "id": deal.id,
        "title": deal.title,
        "reason": reason,
        "status": deal.status,
        "stage_id": deal.stage_id,
        "stage_name": deal.stage.name if deal.stage else "",
        "client_id": deal.client_id if deal._queue_client_visible else None,
        "owner_id": deal.owner_id,
        "amount": str(deal.amount) if amounts_visible else None,
        "currency": deal.currency if amounts_visible else "",
        "risk_level": risk_level,
        "risk_percent": risk_percent,
        "attention_at": (deal.stage_entered_at if reason == "sla_overdue" and deal.stage_entered_at else deal.updated_at).isoformat(),
        "href": f"/app/deals?deal={deal.id}",
    }


def _appointment_item(appointment, *, user=None):
    return {
        "type": "appointment",
        "id": appointment.id,
        "title": appointment.client.full_name if appointment._queue_client_visible else f"Appointment #{appointment.id}",
        "status": appointment.status,
        "client_id": appointment.client_id if appointment._queue_client_visible else None,
        "lead_id": appointment.lead_id,
        "service_id": appointment.service_id,
        "resource_id": appointment.resource_id,
        "resource_name": appointment.resource.name if appointment.resource else "",
        "start_at": appointment.start_at.isoformat(),
        "end_at": appointment.end_at.isoformat(),
        "href": f"/app/appointments/{appointment.id}",
    }


def _conversation_item(conversation, *, reason, now=None, user=None):
    now = now or timezone.now()
    sla_minutes = HANDOFF_RESPONSE_SLA_MINUTES if reason in {"handoff_required", "handoff_sla_overdue"} else UNREAD_RESPONSE_SLA_MINUTES
    sla_due_at = conversation.last_inbound_at + timezone.timedelta(minutes=sla_minutes) if conversation.last_inbound_at else None
    sla_overdue_minutes = max(0, round((now - sla_due_at).total_seconds() / 60)) if sla_due_at and now > sla_due_at else 0
    return {
        "type": "conversation",
        "id": conversation.id,
        "title": (conversation.client.full_name if conversation._queue_client_visible else f"Conversation #{conversation.id}") if conversation.client_id else conversation.external_user_id or f"Conversation #{conversation.id}",
        "reason": reason,
        "channel": conversation.channel,
        "priority": conversation.priority,
        "unread_count": conversation.unread_count,
        "handoff_required": conversation.handoff_required,
        "handoff_reason": conversation.handoff_reason,
        "client_id": conversation.client_id if conversation._queue_client_visible else None,
        "lead_id": conversation.lead_id,
        "deal_id": conversation.deal_id,
        "assigned_to_id": conversation.assigned_to_id,
        "last_message_at": conversation.last_message_at.isoformat() if conversation.last_message_at else None,
        "last_inbound_at": conversation.last_inbound_at.isoformat() if conversation.last_inbound_at else None,
        "sla_minutes": sla_minutes,
        "sla_due_at": sla_due_at.isoformat() if sla_due_at else None,
        "sla_overdue_minutes": sla_overdue_minutes,
        "href": f"/app/conversations?conversation={conversation.id}",
    }


def _hours_since(value, *, now):
    if not value:
        return None
    return round((now - value).total_seconds() / 3600, 1)


def _without_archived(queryset):
    if any(field.name == "is_archived" for field in queryset.model._meta.fields):
        return queryset.filter(is_archived=False)
    return queryset
