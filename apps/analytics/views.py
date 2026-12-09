from datetime import timedelta
from zoneinfo import ZoneInfo

from django.db.models import Count, Sum
from django.db.models.functions import TruncDate
from django.utils import timezone
from apps.scheduling.valuation import appointment_price_expression
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework import serializers

from apps.analytics.crm_metrics import _scoped, build_crm_operational_metrics
from apps.analytics.financial_metrics import financial_report
from apps.analytics.models import AnalyticsEvent, ReportWidget, ScheduledReport
from apps.analytics.reports import build_report_summary
from apps.analytics.serializers import AnalyticsEventSerializer, ReportWidgetSerializer, ScheduledReportSerializer
from apps.core.audit import write_audit_log
from apps.core.date_ranges import parse_bounded_date_range
from apps.core.export_jobs import request_report_export
from apps.core.models import AuditLog
from apps.core.serializers import ExportJobSerializer
from apps.businesses.access import Actions, Resources, assert_can
from apps.businesses.capabilities import assert_resource_enabled
from apps.core.permissions import accessible_businesses, user_can_access_business
from apps.core.viewsets import TenantModelViewSet
from apps.core.work_queues import overdue_tasks_queryset
from apps.leads.models import Lead
from apps.integrations.models import BusinessConnector, BusinessEvent
from apps.scheduling.models import Appointment
from apps.tasks.models import Task

SALES_REVENUE_EVENT_TYPES = [
    "sale.recorded",
    "sale_imported",
    "kaspi_order_imported",
    "kaspi_sale_detected",
    "moysklad_sale_imported",
]


class AnalyticsEventViewSet(TenantModelViewSet):
    queryset = AnalyticsEvent.objects.select_related("business", "client")
    serializer_class = AnalyticsEventSerializer


class ReportWidgetViewSet(TenantModelViewSet):
    queryset = ReportWidget.objects.select_related("business")
    serializer_class = ReportWidgetSerializer
    access_resource = Resources.ANALYTICS


class ScheduledReportViewSet(TenantModelViewSet):
    queryset = ScheduledReport.objects.select_related("business", "created_by")
    serializer_class = ScheduledReportSerializer
    access_resource = Resources.ANALYTICS

    def perform_create(self, serializer):
        self._enforce_business_access(serializer)
        instance = serializer.save(created_by=self.request.user)
        write_audit_log(self.request, AuditLog.Actions.CREATE, instance, business=instance.business)


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def owner_dashboard(request):
    business = _resolve_business(request)
    assert_can(request.user, business, Resources.ANALYTICS, Actions.VIEW)
    assert_resource_enabled(business, Resources.ANALYTICS)
    today = timezone.localdate(timezone=ZoneInfo(business.timezone))
    financial_start, financial_end = parse_bounded_date_range(
        {**request.query_params.dict(), "end": request.query_params.get("end") or today.isoformat()},
        default_days=1,
    )
    financial = financial_report(business, user=request.user, start_date=financial_start, end_date=financial_end)

    leads = _scoped(Lead.objects.filter(business=business), request.user, business, Resources.LEADS)
    appointments = _scoped(Appointment.objects.filter(business=business), request.user, business, Resources.APPOINTMENTS)
    tasks = _scoped(Task.objects.filter(business=business), request.user, business, Resources.TASKS)

    total_leads = leads.count()
    leads_with_appointment = leads.filter(status=Lead.Statuses.APPOINTMENT_CREATED).count()
    conversion = round((leads_with_appointment / total_leads) * 100) if total_leads else 0

    leads_by_source = list(
        leads.values("source")
        .annotate(count=Count("id"))
        .order_by("-count", "source")
    )
    completed_appointments = appointments.filter(status=Appointment.Statuses.COMPLETED)
    service_value_estimate = completed_appointments.aggregate(total=Sum(appointment_price_expression()))["total"] or 0
    sales_events = BusinessEvent.objects.filter(business=business, event_type__in=SALES_REVENUE_EVENT_TYPES)
    now = timezone.now()
    open_tasks = tasks.exclude(status__in=[Task.Statuses.DONE, Task.Statuses.CANCELLED])
    new_leads_count = leads.filter(status=Lead.Statuses.NEW).count()
    overdue_tasks_count = overdue_tasks_queryset(queryset=open_tasks, now=now).count()
    crm_operational_metrics = build_crm_operational_metrics(business, user=request.user, now=now)
    sales_events_count = sales_events.count()
    connected_connectors = BusinessConnector.objects.filter(
        business=business,
        status__in=[BusinessConnector.Statuses.CONNECTED, BusinessConnector.Statuses.SYNCING],
    )
    connector_health = crm_operational_metrics["connector_health"]
    latest_business_events = _latest_business_events(business)
    setup_sources = {
        "landing": bool(business.landing_id or business.landing_domain or business.landing_preview_url),
        "lead_form": business.lead_forms.filter(is_active=True).exists(),
        "sales_data": sales_events.exists(),
        "communications": connected_connectors.filter(capability=BusinessConnector.Capabilities.COMMUNICATIONS).exists(),
        "inventory": connected_connectors.filter(capability=BusinessConnector.Capabilities.INVENTORY).exists(),
    }
    setup_score = round((sum(1 for value in setup_sources.values() if value) / len(setup_sources)) * 100)
    recommendations = _build_owner_recommendations(
        has_sales_data=sales_events.exists(),
        new_leads_count=new_leads_count,
        overdue_tasks_count=overdue_tasks_count,
        setup_sources=setup_sources,
    )

    mobile_onboarding = _build_mobile_owner_onboarding(
        business=business,
        setup_score=setup_score,
        setup_sources=setup_sources,
        has_sales_data=sales_events.exists(),
        new_leads_count=new_leads_count,
        overdue_tasks_count=overdue_tasks_count,
    )

    response_payload = {
        "business": business.id,
        "new_leads": new_leads_count,
        "total_leads": total_leads,
        "leads_by_source": leads_by_source,
        "appointments_today": appointments.alias(
            business_date=TruncDate("start_at", tzinfo=ZoneInfo(business.timezone)),
        ).filter(business_date=today).count(),
        "appointments_completed": completed_appointments.count(),
        "no_show_count": appointments.filter(status=Appointment.Statuses.NO_SHOW).count(),
        "conversion_lead_to_appointment": conversion,
        "open_tasks": open_tasks.count(),
        "overdue_tasks": overdue_tasks_count,
        "manager_response_time": None,
        "financial": financial,
        "operational_values": {"completed_services_estimate": str(service_value_estimate), "currency": business.currency},
        # Deprecated ambiguous fields deliberately contain no financial amount.
        "revenue_estimate": None,
        "sales_events_count": sales_events_count,
        "revenue": {
            "today": None, "yesterday": None, "total_estimate": None, "growth_percent": None,
        },
        "business_pulse": _build_business_pulse(
            has_sales_data=sales_events.exists(),
            new_leads_count=new_leads_count,
            overdue_tasks_count=overdue_tasks_count,
            top_source=leads_by_source[0]["source"] if leads_by_source else "",
            setup_score=setup_score,
        ),
        "recommendations": recommendations,
        "quick_connect": [
            {
                "key": "whatsapp",
                "title": "Подключить WhatsApp",
                "description": "Чтобы заявки и переписка попадали в PlatformaCRM, а владелец видел обработку клиентов.",
                "status": "connect" if not setup_sources["communications"] else "connected",
                "href": "/app/integrations",
            },
            {
                "key": "excel_csv",
                "title": "Загрузить Excel / CSV",
                "description": "Дайте PlatformaCRM продажи и услуги, чтобы dashboard показывал бизнес, а не пустоту.",
                "status": "connect" if not setup_sources["sales_data"] else "connected",
                "href": "/app/settings#data-tools",
            },
            {
                "key": "staff",
                "title": "Добавить сотрудников",
                "description": "Назначайте заявки и задачи, чтобы видеть ответственность по каждому клиенту.",
                "status": "connect",
                "href": "/app/settings",
            },
        ],
        "setup": {
            "score": setup_score,
            "sources": setup_sources,
        },
        "data_quality": {
            "has_sales_data": sales_events.exists(),
            "sales_events_count": sales_events_count,
            "financial_state": financial["state"],
            "financial_reason": financial["reason"],
            "recommendation": "Импортные события и оценки услуг не подтверждают поступления. Финансовые показатели требуют проверенного источника.",
        },
        "connector_health": connector_health,
        "latest_business_events": latest_business_events,
        "crm_funnel": crm_operational_metrics["crm_funnel"],
        "crm_metrics_meta": crm_operational_metrics["meta"],
        "manager_performance": crm_operational_metrics["manager_performance"],
        "ai_insight_cards": crm_operational_metrics["ai_insight_cards"],
        "attention_items": _build_attention_items(
            new_leads_count=new_leads_count,
            overdue_tasks_count=overdue_tasks_count,
            connector_health=connector_health,
            has_sales_data=sales_events.exists(),
        ),
        "mobile_onboarding": mobile_onboarding,
    }
    return Response(response_payload)


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def report_summary(request):
    business = _resolve_business(request)
    assert_resource_enabled(business, Resources.ANALYTICS)
    assert_can(request.user, business, Resources.ANALYTICS, Actions.VIEW)
    if request.query_params.get("view") == "workspace":
        from apps.analytics.workspace import build_analytics_workspace, workspace_period

        start_date, end_date = workspace_period(business, request.query_params)
        comparison = request.query_params.get("compare", "")
        if comparison not in ("", "previous"):
            raise ValidationError({"compare": "Use previous."})
        return Response(build_analytics_workspace(business, user=request.user, start_date=start_date,
                                                 end_date=end_date, compare=comparison == "previous"))
    start_date, end_date = parse_bounded_date_range(request.query_params)
    return Response(
        build_report_summary(
            business,
            user=request.user,
            start_date=start_date,
            end_date=end_date,
        )
    )


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def report_accrual_register(request):
    from apps.analytics.accrual_register import accrual_register_csv, build_accrual_register
    from apps.analytics.manual_finance import can_view_manual_accruals
    from apps.analytics.workspace import workspace_period

    business = _resolve_business(request)
    if not can_view_manual_accruals(business, request.user):
        raise PermissionDenied()
    start, end = workspace_period(business, request.query_params)
    register = build_accrual_register(business, start, end)
    revision = request.query_params.get("export_revision")
    if revision is None:
        response = Response(register)
    else:
        response = accrual_register_csv(register, revision=revision, start_date=start, end_date=end)
        write_audit_log(request, AuditLog.Actions.CREATE, business, business=business,
                        metadata={"kind": "export", "entity_type": "analytics_report",
                                  "report": "workspace_accruals", "count": len(register["rows"])})
    response["Cache-Control"] = "private, no-store"
    return response


@api_view(["GET", "POST"])
@permission_classes([IsAuthenticated])
def report_financial_reconciliation(request):
    from apps.analytics.manual_finance import can_view_manual_accruals
    from apps.analytics.reconciliation import (
        CHARGE_SCAN_LIMIT, ISSUE_TYPES, ReconciliationChanged, build_normalized_reconciliation,
        build_reconciliation, reconciliation_csv,
    )
    from apps.analytics.workspace import workspace_period
    from apps.branches.access import accessible_branches
    from apps.payments.charge_reconciliation import ReconciliationScanLimit
    from apps.payments.history_reconciliation import RECONCILIATION_SOURCES
    from apps.payments.reconciliation_inputs import REVIEW_ISSUES, SOURCE, add_reconciliation_input, import_reconciliation_statement
    from apps.payments.reconciliation_payloads import ReconciliationInputSerializer, ReconciliationStatementSerializer

    business = _resolve_business(request)
    if not can_view_manual_accruals(business, request.user):
        raise PermissionDenied()
    if request.method == "POST":
        if request.content_type.split(";", 1)[0].lower() == "multipart/form-data":
            form = ReconciliationStatementSerializer(data=request.data)
            form.is_valid(raise_exception=True)
            result = import_reconciliation_statement(actor=request.user, business=business, **form.validated_data)
            return Response(result, status=201 if result["created"] else 200, headers={"Cache-Control": "private, no-store"})
        form = ReconciliationInputSerializer(data=request.data)
        form.is_valid(raise_exception=True)
        row, created = add_reconciliation_input(actor=request.user, business=business, **form.validated_data)
        return Response({"id": row.pk}, status=201 if created else 200, headers={"Cache-Control": "private, no-store"})
    start, end = workspace_period(business, request.query_params)
    source = request.query_params.get("source")
    if source is not None and source not in (*RECONCILIATION_SOURCES, SOURCE):
        raise ValidationError({"source": "Select an available reconciliation source."})
    revision = request.query_params.get("export_revision")
    issue_type = request.query_params.get("issue")
    if issue_type is not None and (revision is None or issue_type not in (REVIEW_ISSUES if source == SOURCE else ISSUE_TYPES)):
        raise ValidationError({"issue": "Select a valid discrepancy type for export."})
    branch_id = request.query_params.get("branch")
    branches = list(accessible_branches(request.user, business).order_by("name", "id").values("id", "name"))
    if branch_id is not None:
        branch_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807).run_validation(branch_id)
        if not any(branch["id"] == branch_id for branch in branches):
            raise ValidationError({"branch": "Select an available branch."})
    try:
        if source == SOURCE:
            report = build_normalized_reconciliation(business, actor=request.user, start=start, end=end,
                                                     branches=branches, branch_id=branch_id)
        else:
            report = build_reconciliation(business, start=start, end_exclusive=end + timedelta(days=1),
                                          branches=branches, branch_id=branch_id, source=source)
    except ReconciliationScanLimit:
        if revision is not None:
            raise ReconciliationChanged() from None
        response = Response({"state": "too_many", "limit": CHARGE_SCAN_LIMIT, "branches": branches})
    else:
        if revision is None:
            response = Response({"state": "ready", **report})
        else:
            response, count = reconciliation_csv(report, revision=revision, start=start, end=end,
                                                 branch_id=branch_id, issue_type=issue_type)
            write_audit_log(request, AuditLog.Actions.CREATE, business, business=business,
                            metadata={"kind": "export", "entity_type": "analytics_report",
                                      "report": "financial_reconciliation", "count": count})
    response["Cache-Control"] = "private, no-store"
    return response


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def report_export(request):
    business = _resolve_business(request)
    assert_resource_enabled(business, Resources.ANALYTICS)
    assert_can(request.user, business, Resources.ANALYTICS, Actions.VIEW)
    report_key = request.query_params.get("report", "source_roi")
    from apps.analytics.workspace_export import WORKSPACE_REPORTS
    from apps.analytics.workspace import workspace_period

    start_date, end_date = (workspace_period(business, request.query_params) if report_key in WORKSPACE_REPORTS
                            else parse_bounded_date_range(request.query_params))
    try:
        response, job = request_report_export(
            business=business,
            actor=request.user,
            report_key=report_key,
            start_date=start_date,
            end_date=end_date,
        )
    except ValueError as exc:
        raise ValidationError({"report": "The report request is not valid."}) from exc
    write_audit_log(
        request,
        AuditLog.Actions.CREATE,
        job or business,
        business=business,
        metadata={"kind": "export", "entity_type": "analytics_report", "report": report_key, "queued": bool(job)},
    )
    if job:
        return Response(ExportJobSerializer(job, context={"request": request}).data, status=202)
    return response



def _build_mobile_owner_onboarding(*, business, setup_score, setup_sources, has_sales_data, new_leads_count, overdue_tasks_count):
    steps = [
        {
            "key": "landing",
            "title": "Лендинг активирован",
            "description": "PlatformaCRM уже знает источник заявок и может принимать лиды из формы.",
            "status": "done" if setup_sources.get("landing") else "todo",
            "href": business.landing_preview_url or "/app/leads",
            "cta": "Открыть лендинг" if business.landing_preview_url else "Проверить заявки",
            "priority": 1,
        },
        {
            "key": "lead_form",
            "title": "Форма заявок подключена",
            "description": "Новая заявка с сайта попадёт в CRM Light и создаст уведомление.",
            "status": "done" if setup_sources.get("lead_form") else "todo",
            "href": "/app/leads",
            "cta": "Открыть CRM",
            "priority": 2,
        },
        {
            "key": "communications",
            "title": "Подключить сообщения",
            "description": "WhatsApp/Telegram/сайт дадут PlatformaCRM живые обращения и историю общения с клиентом.",
            "status": "done" if setup_sources.get("communications") else "todo",
            "href": "/app/integrations",
            "cta": "Подключить канал",
            "priority": 3,
        },
        {
            "key": "sales_data",
            "title": "Загрузить продажи",
            "description": "Импорт сохраняет сведения о продажах отдельно от проверенных поступлений.",
            "status": "done" if has_sales_data else "todo",
            "href": "/app/settings#data-tools",
            "cta": "Загрузить Excel",
            "priority": 4,
        },
        {
            "key": "team",
            "title": "Добавить сотрудников",
            "description": "Назначайте заявки и задачи, чтобы владелец видел ответственность и скорость обработки.",
            "status": "todo",
            "href": "/app/settings",
            "cta": "Добавить команду",
            "priority": 5,
        },
    ]
    todo_steps = [step for step in steps if step["status"] != "done"]
    if overdue_tasks_count:
        headline = "Есть задачи, которые требуют реакции"
        subtext = f"{overdue_tasks_count} задач просрочены. Начните с них, чтобы не потерять клиентов."
        primary_action = {"label": "Открыть задачи", "href": "/app/tasks"}
    elif new_leads_count:
        headline = "Новые заявки ждут обработки"
        subtext = f"{new_leads_count} заявок нужно быстро разобрать или назначить менеджеру."
        primary_action = {"label": "Открыть заявки", "href": "/app/leads"}
    elif todo_steps:
        headline = "PlatformaCRM готовится увидеть бизнес полностью"
        subtext = "Подключайте источники по шагам. Первый месяц расширенного доступа уже включён."
        primary_action = {"label": todo_steps[0]["cta"], "href": todo_steps[0]["href"]}
    else:
        headline = "Базовый контур подключён"
        subtext = "CRM, форма и данные готовы. Следующий шаг — AI-задачи и регулярные отчёты владельцу."
        primary_action = {"label": "Открыть AI", "href": "/app/ai"}
    return {
        "headline": headline,
        "subtext": subtext,
        "score": setup_score,
        "primary_action": primary_action,
        "steps": steps,
        "next_step_key": todo_steps[0]["key"] if todo_steps else "ai",
    }


def _build_business_pulse(*, has_sales_data, new_leads_count, overdue_tasks_count, top_source, setup_score):
    if not has_sales_data:
        return {
            "tone": "setup",
            "title": "Операционная CRM доступна",
            "text": "Заявки, записи и задачи доступны. Финансовые показатели требуют проверенного источника.",
            "primary_action": {"label": "Открыть заявки", "href": "/app/leads"},
        }
    if overdue_tasks_count:
        return {
            "tone": "warning",
            "title": "Есть просроченные задачи",
            "text": f"{overdue_tasks_count} задач требуют реакции. Проверьте ответственных, чтобы заявки не зависали без обработки.",
            "primary_action": {"label": "Открыть задачи", "href": "/app/tasks"},
        }
    if new_leads_count:
        return {
            "tone": "attention",
            "title": "Новые заявки ждут обработки",
            "text": f"Сегодня в работе {new_leads_count} новых заявок. Быстрая реакция поможет не потерять клиентов.",
            "primary_action": {"label": "Открыть заявки", "href": "/app/leads"},
        }
    return {
        "tone": "setup",
        "title": "Настройка бизнеса продолжается",
        "text": f"Готовность подключения: {setup_score}%. Добавьте сотрудников, услуги и источники данных, чтобы dashboard стал полезнее.",
        "primary_action": {"label": "Открыть настройки", "href": "/app/settings#operations-setup"},
    }


def _build_owner_recommendations(*, has_sales_data, new_leads_count, overdue_tasks_count, setup_sources):
    recommendations = []
    if not setup_sources.get("communications"):
        recommendations.append({
            "key": "connect_communications",
            "title": "Подключить WhatsApp / Telegram",
            "description": "Так заявки и сообщения начнут попадать в единый кабинет, а сотрудники смогут быстрее отвечать клиентам.",
            "priority": "high",
            "action_label": "Подключить",
            "href": "/app/integrations",
        })
    if not has_sales_data:
        recommendations.append({
            "key": "upload_sales",
            "title": "Загрузить продажи",
            "description": "Импорт сохраняет сведения о продажах. Он не подтверждает поступления из учётной системы.",
            "priority": "high",
            "action_label": "Загрузить данные",
            "href": "/app/settings#data-tools",
        })
    if new_leads_count:
        recommendations.append({
            "key": "process_new_leads",
            "title": "Разобрать новые заявки",
            "description": f"{new_leads_count} новых заявок ждут реакции. Назначьте ответственного или создайте задачу.",
            "priority": "medium",
            "action_label": "Открыть заявки",
            "href": "/app/leads",
        })
    if overdue_tasks_count:
        recommendations.append({
            "key": "fix_overdue_tasks",
            "title": "Закрыть просроченные задачи",
            "description": f"{overdue_tasks_count} задач просрочены. Это риск потерять клиента или не выполнить обещанное действие.",
            "priority": "high",
            "action_label": "Открыть задачи",
            "href": "/app/tasks",
        })
    if not recommendations:
        recommendations.append({
            "key": "next_growth_step",
            "title": "Подключить следующий источник данных",
            "description": "Добавьте канал, сотрудников или склад, чтобы PlatformaCRM показывал больше причин роста и просадок.",
            "priority": "medium",
            "action_label": "Открыть интеграции",
            "href": "/app/integrations",
        })
    return recommendations[:4]

def _resolve_business(request):
    business_id = request.query_params.get("business")
    businesses = accessible_businesses(request.user)
    if business_id:
        try:
            business_id = int(business_id)
        except (ValueError, TypeError):
            raise ValidationError({"business": "Use a valid business ID."})
        if not 0 < business_id <= 9223372036854775807:
            raise ValidationError({"business": "Use a valid business ID."})
        business = businesses.filter(id=business_id).first()
        if business is None:
            raise ValidationError({"business": "Business is not available."})
        return business
    business = businesses.first()
    if business is None:
        raise ValidationError({"business": "Business is required."})
    if not user_can_access_business(request.user, business):
        raise ValidationError({"business": "Business is not available."})
    return business


def _latest_business_events(business):
    events = BusinessEvent.objects.filter(business=business).select_related("connector").order_by("-occurred_at", "-created_at")[:6]
    return [
        {
            "id": event.id,
            "event_type": event.event_type,
            "source": event.source,
            "connector": event.connector.name if event.connector else "",
            "occurred_at": event.occurred_at.isoformat(),
            "status": event.status,
            "amount": None,
            "financial_verification": "not_verified",
        }
        for event in events
    ]


def _build_attention_items(*, new_leads_count, overdue_tasks_count, connector_health, has_sales_data):
    items = []
    if new_leads_count:
        items.append({"key": "new_leads", "count": new_leads_count, "tone": "warning", "href": "/app/leads"})
    if overdue_tasks_count:
        items.append({"key": "overdue_tasks", "count": overdue_tasks_count, "tone": "danger", "href": "/app/tasks"})
    if connector_health["error"]:
        items.append({"key": "connector_errors", "count": connector_health["error"], "tone": "danger", "href": "/app/integrations"})
    if connector_health["pending"]:
        items.append({"key": "connector_pending", "count": connector_health["pending"], "tone": "info", "href": "/app/integrations"})
    if not has_sales_data:
        items.append({"key": "sales_data", "count": 0, "tone": "info", "href": "/app/integrations"})
    return items[:5]
