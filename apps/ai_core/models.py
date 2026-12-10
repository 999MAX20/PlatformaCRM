import uuid

from django.conf import settings
from django.db import models

from apps.businesses.models import Business, TimeStampedModel
from apps.core.sanitization import SanitizedErrorFieldsMixin


class AIRequestLog(models.Model):
    class Sources(models.TextChoices):
        CRM = "crm", "CRM"
        BOT = "bot", "Bot"
        AUTOMATION = "automation", "Automation"

    business = models.ForeignKey(Business, on_delete=models.CASCADE, related_name="ai_request_logs")
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="ai_request_logs",
    )
    source = models.CharField(max_length=32, choices=Sources.choices)
    prompt_type = models.CharField(max_length=64)
    input_json = models.JSONField(default=dict, blank=True)
    output_text = models.TextField(blank=True)
    model = models.CharField(max_length=128, blank=True)
    tokens_used = models.PositiveIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]

    def __str__(self):
        return f"{self.source}:{self.prompt_type} for {self.business}"


class AICommunicationPolicy(TimeStampedModel):
    """The single platform-wide configuration for customer and employee dialogue."""

    id = models.PositiveSmallIntegerField(primary_key=True, default=1, editable=False)
    revision = models.PositiveIntegerField(default=1)
    formal_russian = models.BooleanField(default=True)
    inbox_helpful_style = models.BooleanField(default=True)
    formy_helpful_style = models.BooleanField(default=True)
    inbox_price_next_step = models.BooleanField(default=False)

    class Meta:
        constraints = [models.CheckConstraint(condition=models.Q(id=1), name="ai_policy_singleton")]


class AIModelCall(models.Model):
    """Operational metadata for a generation call. Request and response text stay out."""

    class Surfaces(models.TextChoices):
        FORMY = "formy", "Formy"
        INBOX = "inbox", "Inbox"
        PREVIEW = "preview", "Test chat"
        CRM = "crm", "CRM agent"

    class Outcomes(models.TextChoices):
        SUCCESS = "success", "Success"
        FAILED = "failed", "Failed"
        MOCK = "mock", "Mock"
        BLOCKED = "blocked", "Blocked"

    business = models.ForeignKey(Business, on_delete=models.CASCADE)
    request_log = models.OneToOneField(AIRequestLog, null=True, on_delete=models.SET_NULL)
    surface = models.CharField(max_length=12, choices=Surfaces.choices)
    operation = models.CharField(max_length=64)
    provider = models.CharField(max_length=32, blank=True)
    model = models.CharField(max_length=128, blank=True)
    outcome = models.CharField(max_length=12, choices=Outcomes.choices)
    error_code = models.CharField(max_length=64, blank=True)
    elapsed_ms = models.PositiveIntegerField()
    tokens = models.PositiveIntegerField(default=0)
    policy_revision = models.PositiveIntegerField(null=True)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        indexes = [models.Index(fields=["surface", "-created_at"], name="ai_model_call_surface_recent")]


class AgentConversation(TimeStampedModel):
    """Private employee threads or one existing customer conversation; never both."""
    class Kinds(models.TextChoices):
        STAFF = "staff", "Employee"
        INBOX = "inbox", "Customer"
        VOICE = "voice", "Interface voice"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    business = models.ForeignKey(Business, on_delete=models.CASCADE, related_name="agent_conversations")
    agent = models.ForeignKey("bots.Bot", on_delete=models.PROTECT, null=True, blank=True, related_name="memory_conversations")
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="agent_conversations")
    inbox_conversation = models.OneToOneField("bots.BotConversation", null=True, blank=True, on_delete=models.CASCADE, related_name="agent_memory")
    kind = models.CharField(max_length=16, choices=Kinds.choices)
    title = models.CharField(max_length=120, blank=True)
    is_archived = models.BooleanField(default=False)
    revision = models.PositiveIntegerField(default=0)
    memory_epoch = models.PositiveIntegerField(default=0)
    memory_since = models.DateTimeField(null=True, blank=True)
    memory_json = models.JSONField(default=dict, blank=True)

    class Meta:
        ordering = ["-updated_at", "-id"]
        indexes = [models.Index(fields=["business", "agent", "owner", "is_archived", "updated_at"], name="ai_thread_owner_recent")]
        constraints = [models.CheckConstraint(
            condition=(models.Q(kind="staff", agent__isnull=False, inbox_conversation__isnull=True)
                       | models.Q(kind="inbox", agent__isnull=False, owner__isnull=True, inbox_conversation__isnull=False)
                       | models.Q(kind="voice", agent__isnull=True, inbox_conversation__isnull=True)),
            name="ai_thread_scope_kind")]


class AgentTurn(TimeStampedModel):
    class Statuses(models.TextChoices):
        PREPARING = "preparing", "Preparing"
        CLARIFYING = "clarifying", "Needs information"
        AWAITING_CONFIRMATION = "awaiting_confirmation", "Needs confirmation"
        EXECUTING = "executing", "Executing"
        COMPLETED = "completed", "Completed"
        FAILED = "failed", "Failed"
        CANCELLED = "cancelled", "Cancelled"
        SUPERSEDED = "superseded", "Replaced"

    conversation = models.ForeignKey(AgentConversation, on_delete=models.CASCADE, related_name="turns")
    sequence = models.PositiveIntegerField()
    idempotency_key = models.CharField(max_length=128)
    request_hash = models.CharField(max_length=64)
    message = models.TextField()
    response = models.TextField(blank=True)
    status = models.CharField(max_length=32, choices=Statuses.choices, default=Statuses.PREPARING)
    mode = models.CharField(max_length=16, default="work")
    context_json = models.JSONField(default=dict, blank=True)
    sources_json = models.JSONField(default=list, blank=True)
    references_json = models.JSONField(default=list, blank=True)
    plan_json = models.JSONField(default=dict, blank=True)
    access_fingerprint = models.CharField(max_length=64)
    runtime_fingerprint = models.CharField(max_length=64)
    memory_epoch = models.PositiveIntegerField(default=0)
    error_code = models.CharField(max_length=64, blank=True)
    completed_at = models.DateTimeField(null=True, blank=True)
    request_log = models.ForeignKey(AIRequestLog, on_delete=models.SET_NULL, null=True, blank=True, related_name="agent_turns")
    tool_calls = models.ManyToManyField("AIToolCallLog", blank=True, related_name="agent_turns")

    class Meta:
        ordering = ["sequence"]
        constraints = [
            models.UniqueConstraint(fields=["conversation", "sequence"], name="ai_turn_sequence"),
            models.UniqueConstraint(fields=["conversation", "idempotency_key"], name="ai_turn_request_key"),
            models.UniqueConstraint(fields=["conversation"], condition=models.Q(status__in=["preparing", "executing"]), name="ai_turn_one_running"),
        ]
        indexes = [models.Index(fields=["conversation", "status", "created_at"], name="ai_turn_thread_status")]


class FormyInboxSchedule(TimeStampedModel):
    business = models.ForeignKey(Business, on_delete=models.CASCADE, related_name="formy_inbox_schedules")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="formy_inbox_schedules")
    local_time = models.TimeField()
    next_run_at = models.DateTimeField(null=True, db_index=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=("business", "user"), name="formy_inbox_schedule_per_user")]


class BusinessKnowledgeItem(TimeStampedModel):
    business = models.ForeignKey(Business, on_delete=models.CASCADE, related_name="knowledge_items")
    bot = models.ForeignKey("bots.Bot", on_delete=models.PROTECT, null=True, blank=True, related_name="knowledge_items")
    connected_agents = models.ManyToManyField("bots.Bot", blank=True, related_name="connected_knowledge_items")
    title = models.CharField(max_length=255)
    content = models.TextField()
    category = models.CharField(max_length=64, blank=True)
    is_active = models.BooleanField(default=True)
    customer_visible = models.BooleanField(default=False)

    class Meta:
        ordering = ["category", "title"]

    def __str__(self):
        return f"{self.title} ({self.business})"


class AgentProfile(TimeStampedModel):
    class Tones(models.TextChoices):
        FRIENDLY = "friendly", "Friendly"
        EXPERT = "expert", "Expert"
        FORMAL = "formal", "Formal"
        SALES = "sales", "Sales"
        SUPPORT = "support", "Support"

    business = models.ForeignKey(Business, on_delete=models.CASCADE, related_name="agent_profiles")
    bot = models.ForeignKey("bots.Bot", on_delete=models.SET_NULL, null=True, blank=True, related_name="agent_profiles")
    name = models.CharField(max_length=255)
    role_description = models.TextField(blank=True)
    tone = models.CharField(max_length=32, choices=Tones.choices, default=Tones.FRIENDLY)
    language = models.CharField(max_length=16, default="ru")
    is_active = models.BooleanField(default=True)
    system_prompt = models.TextField(blank=True)
    rules_json = models.JSONField(default=dict, blank=True)
    allowed_tools_json = models.JSONField(default=dict, blank=True)
    escalation_rules_json = models.JSONField(default=dict, blank=True)

    class Meta:
        ordering = ["-is_active", "name"]
        indexes = [
            models.Index(fields=["business", "is_active"]),
            models.Index(fields=["bot", "is_active"]),
        ]

    def __str__(self):
        return f"{self.name} ({self.business})"


class AIToolCallLog(SanitizedErrorFieldsMixin, models.Model):
    sanitized_text_fields = ("error",)
    class Statuses(models.TextChoices):
        SUGGESTED = "suggested", "Suggested"
        EXECUTING = "executing", "Executing"
        EXECUTED = "executed", "Executed"
        FAILED = "failed", "Failed"
        REJECTED = "rejected", "Rejected"

    business = models.ForeignKey(Business, on_delete=models.CASCADE, related_name="ai_tool_call_logs")
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="ai_tool_call_logs",
    )
    conversation = models.ForeignKey(
        "bots.BotConversation",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="ai_tool_call_logs",
    )
    tool_name = models.CharField(max_length=64)
    input_json = models.JSONField(default=dict, blank=True)
    output_json = models.JSONField(default=dict, blank=True)
    status = models.CharField(max_length=32, choices=Statuses.choices, default=Statuses.SUGGESTED)
    error = models.TextField(blank=True)
    attempts = models.PositiveSmallIntegerField(default=0)
    locked_at = models.DateTimeField(null=True, blank=True)
    executed_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["business", "status", "tool_name"]),
            models.Index(fields=["conversation", "status"]),
        ]

    def __str__(self):
        return f"{self.tool_name} ({self.status}) for {self.business}"


class AIJob(SanitizedErrorFieldsMixin, TimeStampedModel):
    sanitized_text_fields = ("error",)
    class Statuses(models.TextChoices):
        PENDING = "pending", "Pending"
        RUNNING = "running", "Running"
        RETRY_SCHEDULED = "retry_scheduled", "Retry scheduled"
        SUCCEEDED = "succeeded", "Succeeded"
        FAILED = "failed", "Failed"

    business = models.ForeignKey(Business, on_delete=models.CASCADE, related_name="ai_jobs")
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="ai_jobs",
    )
    source = models.CharField(max_length=32, choices=AIRequestLog.Sources.choices, default=AIRequestLog.Sources.CRM)
    prompt_type = models.CharField(max_length=64)
    input_json = models.JSONField(default=dict, blank=True)
    result_json = models.JSONField(default=dict, blank=True)
    idempotency_key = models.CharField(max_length=160)
    status = models.CharField(max_length=32, choices=Statuses.choices, default=Statuses.PENDING)
    attempts = models.PositiveSmallIntegerField(default=0)
    max_attempts = models.PositiveSmallIntegerField(default=3)
    next_retry_at = models.DateTimeField(null=True, blank=True)
    locked_at = models.DateTimeField(null=True, blank=True)
    completed_at = models.DateTimeField(null=True, blank=True)
    error = models.TextField(blank=True)
    request_log = models.OneToOneField(
        AIRequestLog,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="job",
    )

    class Meta:
        ordering = ["-created_at"]
        constraints = [
            models.UniqueConstraint(fields=["business", "idempotency_key"], name="unique_ai_job_idempotency_key"),
        ]
        indexes = [
            models.Index(fields=["business", "status", "created_at"]),
            models.Index(fields=["status", "next_retry_at"]),
        ]


class ApprovalRequest(TimeStampedModel):
    class Statuses(models.TextChoices):
        PENDING = "pending", "Pending"
        APPROVED = "approved", "Approved"
        REJECTED = "rejected", "Rejected"
        EXPIRED = "expired", "Expired"
        EXECUTED = "executed", "Executed"

    class ActionTypes(models.TextChoices):
        AI_PIPELINE = "ai_pipeline", "AI pipeline"
        AI_OUTREACH = "ai_outreach", "AI outreach"
        AI_AUTOMATION = "ai_automation", "AI automation"
        CAMPAIGN_LAUNCH = "campaign_launch", "Campaign launch"
        APPOINTMENT_CHANGE = "appointment_change", "Appointment change"
        EXPORT = "export", "Export"

    business = models.ForeignKey(Business, on_delete=models.CASCADE, related_name="approval_requests")
    requested_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="approval_requests",
    )
    required_role = models.CharField(max_length=32, blank=True)
    action_type = models.CharField(max_length=64, choices=ActionTypes.choices)
    payload = models.JSONField(default=dict, blank=True)
    source_object_type = models.CharField(max_length=64, blank=True)
    source_object_id = models.CharField(max_length=64, blank=True)
    ai_request_log = models.ForeignKey(
        AIRequestLog,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="approval_requests",
    )
    ai_tool_call_log = models.ForeignKey(
        AIToolCallLog,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="approval_requests",
    )
    status = models.CharField(max_length=32, choices=Statuses.choices, default=Statuses.PENDING)
    approved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="approved_ai_requests",
    )
    approved_at = models.DateTimeField(null=True, blank=True)
    rejected_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="rejected_ai_requests",
    )
    rejected_at = models.DateTimeField(null=True, blank=True)
    reason = models.TextField(blank=True)
    expires_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["business", "status", "action_type"]),
            models.Index(fields=["requested_by", "status"]),
        ]

    def __str__(self):
        return f"{self.action_type} approval ({self.status}) for {self.business}"
