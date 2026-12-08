from apps.core.client_projection import client_relation_q, client_search_q
from apps.tasks.localized_search import with_localized_search_title
from django.db import transaction
from django.db.models import Case, Count, IntegerField, Q, Value, When
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from rest_framework import status
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.pagination import PageNumberPagination
from rest_framework.response import Response

from apps.activities.services import write_activity_event
from apps.activities.taxonomy import ActivityEvents
from apps.businesses.access import Actions, Resources, assert_can, scope_queryset
from apps.businesses.models import Business
from apps.core.audit import write_audit_log
from apps.core.idempotency import IdempotentCRMCreateMixin
from apps.core.models import AuditLog
from apps.core.viewsets import TenantModelViewSet
from apps.core.work_queues import overdue_tasks_queryset
from apps.tasks.models import Task, TaskComment
from apps.tasks.mutations import task_command
from apps.tasks.serializers import TaskWaitSerializer
from apps.tasks.policy import validate_assignment
from rest_framework.exceptions import PermissionDenied, APIException
from apps.tasks.selectors import task_workload_payload, task_day_bounds
from apps.tasks.serializers import TaskCancelSerializer, TaskCommentSerializer, TaskDetailsUpdateSerializer, TaskSerializer, TaskSnoozeSerializer
from apps.tasks.services import (
    add_task_watcher,
    assign_task,
    assign_task_to_me,
    cancel_task,
    complete_task,
    create_task_notification,
    reopen_task,
    wait_task,
    resume_task,
    set_task_due_today,
    set_task_due_tomorrow,
    snooze_task,
    start_task,
    update_task_details,
    undo_cancel_task,
)
from apps.tasks.templates import task_templates_payload


class TaskPagination(PageNumberPagination):
    page_size_query_param = "page_size"
    max_page_size = 100


class TaskViewSet(IdempotentCRMCreateMixin, TenantModelViewSet):
    queryset = Task.objects.select_related(
        "business",
        "client",
        "lead",
        "lead__client",
        "deal",
        "appointment",
        "appointment__service",
        "conversation",
        "conversation__client",
        "parent_task",
        "assignee",
        "created_by",
        "specialist",
        "business",
        "appointment__branch",
        "appointment__resource",
        "completed_by",
    ).prefetch_related("watchers")
    serializer_class = TaskSerializer
    pagination_class = TaskPagination

    def get_queryset(self):
        return self._apply_ordering(self._build_queryset(apply_bucket=True))

    def _build_queryset(self, apply_bucket=False):
        queryset = super().get_queryset().annotate(
            comments_count=Count("comments", distinct=True),
            watchers_count=Count("watchers", distinct=True),
            priority_rank=Case(
                When(priority=Task.Priorities.URGENT, then=Value(0)),
                When(priority=Task.Priorities.HIGH, then=Value(1)),
                When(priority=Task.Priorities.NORMAL, then=Value(2)),
                When(priority=Task.Priorities.LOW, then=Value(3)),
                default=Value(4),
                output_field=IntegerField(),
            ),
            due_missing=Case(
                When(due_at__isnull=True, then=Value(1)),
                default=Value(0),
                output_field=IntegerField(),
            ),
        )
        business_id = self.request.query_params.get("business")
        if business_id:
            if not str(business_id).isdigit():
                raise ValidationError({"business": "Invalid business."})
            queryset = queryset.filter(business_id=business_id)
        client_ids = self.parse_query_id_list("client_ids")
        if client_ids:
            queryset = queryset.filter((client_relation_q(self.request.user) & Q(client_id__in=client_ids)) | (client_relation_q(self.request.user, path="conversation__client") & Q(conversation__client_id__in=client_ids))).distinct()
        lead_ids = self.parse_query_id_list("lead_ids")
        if lead_ids:
            queryset = queryset.filter(Q(lead_id__in=lead_ids) | Q(conversation__lead_id__in=lead_ids)).distinct()
        deal_ids = self.parse_query_id_list("deal_ids")
        if deal_ids:
            queryset = queryset.filter(Q(deal_id__in=deal_ids) | Q(conversation__deal_id__in=deal_ids)).distinct()
        appointment_ids = self.parse_query_id_list("appointment_ids")
        if appointment_ids:
            queryset = queryset.filter(appointment_id__in=appointment_ids)
        conversation_ids = self.parse_query_id_list("conversation_ids")
        if conversation_ids:
            queryset = queryset.filter(conversation_id__in=conversation_ids)
        status_filter = self.request.query_params.get("status")
        priority_filter = self.request.query_params.get("priority")
        assignee_filter = self.request.query_params.get("assignee")
        search = (self.request.query_params.get("search") or "").strip()
        due_filter = self.request.query_params.get("due")
        relation_filter = self.request.query_params.get("relation")
        due_from = self.request.query_params.get("due_from")
        due_to = self.request.query_params.get("due_to")
        tab = self.request.query_params.get("tab")
        bucket = self.request.query_params.get("bucket")
        if status_filter == "active":
            queryset = queryset.exclude(status__in=[Task.Statuses.DONE, Task.Statuses.CANCELLED])
        elif status_filter:
            queryset = queryset.filter(status=status_filter)
        if priority_filter:
            queryset = queryset.filter(priority=priority_filter)
        if assignee_filter == "unassigned":
            queryset = queryset.filter(assignee__isnull=True)
        elif assignee_filter:
            queryset = queryset.filter(assignee_id=assignee_filter)
        if search:
            queryset = with_localized_search_title(queryset, self.request.query_params.get("locale", "en"))
            queryset = queryset.filter(
                Q(title__icontains=search)
                | Q(localized_search_title__contains=search.casefold())
                | Q(description__icontains=search)
                | client_search_q(self.request.user, search, fields=("full_name",))
                | Q(deal__title__icontains=search)
                | (Q(conversation__client__isnull=True, conversation__external_user_id__icontains=search) | (client_relation_q(self.request.user, path="conversation__client") & Q(conversation__external_user_id__icontains=search)))
                | client_search_q(self.request.user, search, path="conversation__client", fields=("full_name",))
                | Q(assignee__full_name__icontains=search)
                | Q(assignee__email__icontains=search)
            )
        if due_filter:
            _, tomorrow = self._day_bounds()
            now = timezone.now()
            if due_filter == "past":
                queryset = queryset.filter(due_at__lt=now).exclude(status__in=[Task.Statuses.DONE, Task.Statuses.CANCELLED])
            elif due_filter == "today":
                queryset = queryset.filter(due_at__gte=timezone.now(), due_at__lt=tomorrow)
            elif due_filter == "none":
                queryset = queryset.filter(due_at__isnull=True)
            elif due_filter == "future":
                queryset = queryset.filter(due_at__gte=tomorrow)
            else:
                raise ValidationError({"due": "Invalid due filter."})
        if relation_filter:
            relation_filters = {
                "client": Q(client__isnull=False),
                "lead": Q(lead__isnull=False),
                "deal": Q(deal__isnull=False),
                "appointment": Q(appointment__isnull=False),
                "conversation": Q(conversation__isnull=False),
                "none": Q(client__isnull=True, lead__isnull=True, deal__isnull=True, appointment__isnull=True, conversation__isnull=True),
            }
            if relation_filter not in relation_filters:
                raise ValidationError({"relation": "Invalid relation filter."})
            queryset = queryset.filter(relation_filters[relation_filter])
        if due_from:
            parsed_due_from = parse_datetime(due_from)
            if not parsed_due_from:
                raise ValidationError({"due_from": "Invalid datetime."})
            queryset = queryset.filter(due_at__gte=parsed_due_from)
        if due_to:
            parsed_due_to = parse_datetime(due_to)
            if not parsed_due_to:
                raise ValidationError({"due_to": "Invalid datetime."})
            queryset = queryset.filter(due_at__lte=parsed_due_to)
        if tab == "my":
            queryset = queryset.filter(assignee=self.request.user)
        elif tab == "created":
            queryset = queryset.filter(created_by=self.request.user)
        elif tab == "watching":
            queryset = queryset.filter(watchers=self.request.user).distinct()
        elif tab == "today":
            _, tomorrow = self._day_bounds()
            queryset = queryset.filter(due_at__gte=timezone.now(), due_at__lt=tomorrow).exclude(status__in=[Task.Statuses.DONE, Task.Statuses.CANCELLED])
        elif tab == "overdue":
            queryset = self._active_queryset(queryset).filter(due_at__lt=timezone.now())
        if apply_bucket and bucket:
            queryset = self._apply_bucket_filter(queryset, bucket)
        return queryset

    def _day_bounds(self):
        business_id = self.request.query_params.get("business")
        business = Business.objects.filter(pk=business_id).first() if str(business_id).isdigit() else None
        return task_day_bounds(business)

    @action(detail=False, methods=["get"])
    def assignees(self, request):
        business_id = request.query_params.get("business", "")
        if not business_id.isdigit():
            raise ValidationError({"business": "Select a business."})
        business = Business.objects.filter(pk=business_id).first()
        if business is None:
            raise ValidationError({"business": "Business not found."})
        assert_can(request.user, business, Resources.TASKS, Actions.VIEW)
        creating = request.query_params.get("intent") == "create"
        assert_can(request.user, business, Resources.TASKS, Actions.CREATE if creating else Actions.UPDATE)
        items = []
        for member in business.members.filter(is_active=True, user__is_active=True).select_related("user").order_by("user__full_name", "pk"):
            try:
                validate_assignment(business=business, actor=request.user, assignee=member.user, creating=creating)
            except APIException:
                continue
            items.append({"id": member.user_id, "name": member.user.full_name or member.user.email})
        return Response(items)

    def _active_queryset(self, queryset):
        return queryset.exclude(status__in=[Task.Statuses.DONE, Task.Statuses.CANCELLED])

    def _apply_bucket_filter(self, queryset, bucket):
        now = timezone.now()
        _, tomorrow = self._day_bounds()
        active_queryset = self._active_queryset(queryset)
        bucket_filters = {
            "overdue": lambda qs: active_queryset.filter(due_at__lt=now),
            "today": lambda qs: active_queryset.filter(due_at__gte=timezone.now(), due_at__lt=tomorrow),
            "later": lambda qs: active_queryset.filter(due_at__gte=tomorrow),
            "noDue": lambda qs: active_queryset.filter(due_at__isnull=True),
            "unassigned": lambda qs: active_queryset.filter(assignee__isnull=True),
            "inProgress": lambda qs: queryset.filter(status=Task.Statuses.IN_PROGRESS),
            "open": lambda qs: queryset.filter(status=Task.Statuses.OPEN),
            "closed": lambda qs: queryset.filter(status__in=[Task.Statuses.DONE, Task.Statuses.CANCELLED]),
        }
        if bucket not in bucket_filters:
            raise ValidationError({"bucket": "Invalid bucket."})
        return bucket_filters[bucket](queryset)

    @action(detail=False, methods=["get"], url_path="summary")
    def summary(self, request):
        queryset = self._build_queryset(apply_bucket=False)
        now = timezone.now()
        _, tomorrow = self._day_bounds()
        active = ~Q(status__in=[Task.Statuses.DONE, Task.Statuses.CANCELLED])
        summary = queryset.aggregate(
            active=Count("id", filter=active, distinct=True),
            done=Count("id", filter=Q(status=Task.Statuses.DONE), distinct=True),
            cancelled=Count("id", filter=Q(status=Task.Statuses.CANCELLED), distinct=True),
            waiting=Count("id", filter=Q(status=Task.Statuses.WAITING), distinct=True),
            overdue=Count("id", filter=active & Q(due_at__lt=now), distinct=True),
            today=Count("id", filter=active & Q(due_at__gte=timezone.now(), due_at__lt=tomorrow), distinct=True),
            later=Count("id", filter=active & Q(due_at__gte=tomorrow), distinct=True),
            noDue=Count("id", filter=active & Q(due_at__isnull=True), distinct=True),
            unassigned=Count("id", filter=active & Q(assignee__isnull=True), distinct=True),
            inProgress=Count("id", filter=Q(status=Task.Statuses.IN_PROGRESS), distinct=True),
            open=Count("id", filter=Q(status=Task.Statuses.OPEN), distinct=True),
            closed=Count(
                "id",
                filter=Q(status__in=[Task.Statuses.DONE, Task.Statuses.CANCELLED]),
                distinct=True,
            ),
        )
        return Response(summary)

    @action(detail=False, methods=["get"], url_path="templates")
    def templates(self, request):
        business_id = request.query_params.get("business")
        if not business_id:
            raise ValidationError({"business": "This query parameter is required."})
        business = Business.objects.filter(id=business_id).first()
        if business is None:
            raise ValidationError({"business": "Business was not found."})
        assert_can(request.user, business, Resources.TASKS, Actions.VIEW)
        return Response(task_templates_payload())

    @action(detail=False, methods=["get"], url_path="workload")
    def workload(self, request):
        business_id = request.query_params.get("business")
        if not business_id:
            raise ValidationError({"business": "This query parameter is required."})
        business = Business.objects.filter(id=business_id).first()
        if business is None:
            raise ValidationError({"business": "Business was not found."})
        assert_can(request.user, business, Resources.TASKS, Actions.VIEW)
        visible_ids = self._build_queryset(apply_bucket=True).filter(business=business).values("pk")
        # Do not carry list-level GROUP BY annotations into per-assignee totals.
        queryset = Task.objects.filter(pk__in=visible_ids, business=business)
        return Response(task_workload_payload(business=business, queryset=queryset))

    def _apply_ordering(self, queryset):
        ordering = self.request.query_params.get("ordering") or "smart"
        ordering_map = {
            "smart": ("priority_rank", "due_missing", "due_at", "-updated_at", "-created_at"),
            "priority": ("priority_rank", "due_missing", "due_at", "-updated_at", "-created_at"),
            "-priority": ("-priority_rank", "due_missing", "due_at", "-updated_at", "-created_at"),
            "due_at": ("due_missing", "due_at", "priority_rank", "-updated_at", "-created_at"),
            "-due_at": ("-due_missing", "-due_at", "priority_rank", "-updated_at", "-created_at"),
            "updated_at": ("updated_at",),
            "-updated_at": ("-updated_at",),
            "created_at": ("created_at",),
            "-created_at": ("-created_at",),
        }
        if ordering not in ordering_map:
            raise ValidationError({"ordering": "Invalid ordering."})
        return queryset.order_by(*ordering_map[ordering])

    def perform_create(self, serializer):
        with transaction.atomic():
            serializer.validated_data.setdefault("created_by", self.request.user)
            super().perform_create(serializer)
            create_task_notification(
                serializer.instance,
                f"New task: {serializer.instance.title}",
                event_code="task-created",
            )

    @task_command
    def update(self, request, *args, **kwargs):
        return super().update(request, *args, **kwargs)

    def perform_update(self, serializer):
        serializer.instance = update_task_details(task=serializer.instance, actor=self.request.user,
                                                  values=serializer.validated_data, request=self.request)

    @action(detail=True, methods=["patch"], url_path="update-details")
    @task_command
    def update_details(self, request, pk=None):
        task = self.get_object()
        serializer = TaskDetailsUpdateSerializer(task, data=request.data, partial=True, context=self.get_serializer_context())
        serializer.is_valid(raise_exception=True)
        if task.status not in {Task.Statuses.OPEN, Task.Statuses.IN_PROGRESS, Task.Statuses.WAITING}:
            raise ValidationError({"status": "Reopen the task before editing details."})
        task = update_task_details(task=task, actor=request.user, request=request, values=serializer.validated_data)
        return Response(self.get_serializer(task).data)

    @action(detail=True, methods=["post"])
    @task_command
    def complete(self, request, pk=None):
        task = self.get_object()
        assert_can(request.user, task.business, Resources.TASKS, Actions.UPDATE, obj=task)
        task = complete_task(task=task, actor=request.user, request=request)
        return Response(self.get_serializer(task).data)

    @action(detail=True, methods=["post"], url_path="start")
    @task_command
    def start(self, request, pk=None):
        task = self.get_object()
        assert_can(request.user, task.business, Resources.TASKS, Actions.UPDATE, obj=task)
        task = start_task(task=task, actor=request.user, request=request)
        return Response(self.get_serializer(task).data)

    @action(detail=True, methods=["post"])
    @task_command
    def cancel(self, request, pk=None):
        task = self.get_object()
        assert_can(request.user, task.business, Resources.TASKS, Actions.UPDATE, obj=task)
        serializer = TaskCancelSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        task = cancel_task(task=task, actor=request.user, reason=serializer.validated_data["reason"], request=request)
        return Response(self.get_serializer(task).data)

    @action(detail=True, methods=["post"], url_path="undo-cancel")
    @task_command
    def undo_cancel(self, request, pk=None):
        task = self.get_object()
        assert_can(request.user, task.business, Resources.TASKS, Actions.UPDATE, obj=task)
        task = undo_cancel_task(task=task, actor=request.user, request=request)
        return Response(self.get_serializer(task).data)

    @action(detail=True, methods=["post"])
    @task_command
    def reopen(self, request, pk=None):
        task = self.get_object()
        assert_can(request.user, task.business, Resources.TASKS, Actions.UPDATE, obj=task)
        task = reopen_task(task=task, actor=request.user, request=request)
        return Response(self.get_serializer(task).data)

    @action(detail=True, methods=["post"])
    @task_command
    def wait(self, request, pk=None):
        task = self.get_object()
        serializer = TaskWaitSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        task = wait_task(task=task, actor=request.user, request=request, **serializer.validated_data)
        return Response(self.get_serializer(task).data)

    @action(detail=True, methods=["post"])
    @task_command
    def resume(self, request, pk=None):
        task = resume_task(task=self.get_object(), actor=request.user, request=request)
        return Response(self.get_serializer(task).data)

    @action(detail=True, methods=["post"])
    @task_command
    def snooze(self, request, pk=None):
        task = self.get_object()
        assert_can(request.user, task.business, Resources.TASKS, Actions.UPDATE, obj=task)
        snoozed_until = request.data.get("snoozed_until")
        if not snoozed_until:
            raise ValidationError({"snoozed_until": "This field is required."})
        serializer = TaskSnoozeSerializer(data={"snoozed_until": snoozed_until})
        serializer.is_valid(raise_exception=True)
        task = snooze_task(task=task, snoozed_until=serializer.validated_data["snoozed_until"], request=request)
        return Response(self.get_serializer(task).data)

    @action(detail=True, methods=["post"])
    @task_command
    def assign(self, request, pk=None):
        task = self.get_unassigned_action_object()
        assert_can(request.user, task.business, Resources.TASKS, Actions.UPDATE, obj=task)
        task = assign_task(task=task, actor=request.user, user_id=request.data.get("user_id"), request=request)
        return Response(self.get_serializer(task).data)


    @action(detail=True, methods=["post"], url_path="assign-to-me")
    @task_command
    def assign_to_me(self, request, pk=None):
        task = self.get_unassigned_action_object()
        assert_can(request.user, task.business, Resources.TASKS, Actions.UPDATE, obj=task)
        task = assign_task_to_me(task=task, actor=request.user, request=request)
        return Response(self.get_serializer(task).data)

    @action(detail=True, methods=["post"], url_path="due-today")
    @task_command
    def due_today(self, request, pk=None):
        task = self.get_object()
        assert_can(request.user, task.business, Resources.TASKS, Actions.UPDATE, obj=task)
        task = set_task_due_today(task=task, request=request)
        return Response(self.get_serializer(task).data)

    @action(detail=True, methods=["post"], url_path="due-tomorrow")
    @task_command
    def due_tomorrow(self, request, pk=None):
        task = self.get_object()
        assert_can(request.user, task.business, Resources.TASKS, Actions.UPDATE, obj=task)
        task = set_task_due_tomorrow(task=task, request=request)
        return Response(self.get_serializer(task).data)

    @action(detail=True, methods=["post"], url_path="add-watcher")
    @task_command
    def add_watcher(self, request, pk=None):
        task = self.get_object()
        assert_can(request.user, task.business, Resources.TASKS, Actions.UPDATE, obj=task)
        task = add_task_watcher(task=task, actor=request.user, user_id=request.data.get("user_id"), request=request)
        return Response(self.get_serializer(task).data)

    @action(detail=True, methods=["post"], url_path="add-comment")
    @task_command
    def add_comment(self, request, pk=None):
        task = self.get_object()
        assert_can(request.user, task.business, Resources.TASKS, Actions.UPDATE, obj=task)
        text = (request.data.get("text") or "").strip()
        if not text:
            raise ValidationError({"text": "This field is required."})
        comment = TaskComment.objects.create(task=task, author=request.user, text=text)
        write_activity_event(request, ActivityEvents.TASK_COMMENT_ADDED, task, text=f"Комментарий к задаче: {task.title}")
        return Response(TaskCommentSerializer(comment).data, status=201)

    @action(detail=True, methods=["get"])
    def comments(self, request, pk=None):
        task = self.get_object()
        comments = task.comments.select_related("author")
        return Response(TaskCommentSerializer(comments, many=True).data)

    @action(detail=True, methods=["delete"], url_path=r"comments/(?P<comment_id>[^/.]+)")
    @transaction.atomic
    def delete_comment(self, request, pk=None, comment_id=None):
        task = self.get_object()
        comment = task.comments.select_related("author").filter(id=comment_id).first()
        if comment is None:
            raise ValidationError({"comment": "Comment was not found for this task."})
        if comment.author_id != request.user.id:
            assert_can(request.user, task.business, Resources.TASKS, Actions.UPDATE, obj=task)
        deleted_comment_id = comment.id
        comment.delete()
        write_activity_event(
            request,
            ActivityEvents.TASK_COMMENT_DELETED,
            task,
            text=f"Комментарий удалён из задачи: {task.title}",
            metadata={
                "kind": "task_comment_deleted",
                "comment_id": deleted_comment_id,
            },
        )
        return Response(status=status.HTTP_204_NO_CONTENT)
