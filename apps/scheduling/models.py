from django.conf import settings
from django.db import models

from apps.businesses.models import Business, TimeStampedModel
from apps.clients.models import Client
from apps.leads.models import Lead
from apps.services.models import Service


class Resource(TimeStampedModel):
    class ResourceTypes(models.TextChoices):
        STAFF = "staff", "Staff"
        ROOM = "room", "Room"
        HALL = "hall", "Hall"
        BOX = "box", "Box"
        EQUIPMENT = "equipment", "Equipment"
        OTHER = "other", "Other"

    business = models.ForeignKey(Business, on_delete=models.CASCADE, related_name="resources")
    branch = models.ForeignKey("branches.Branch", on_delete=models.PROTECT, null=True, blank=True, related_name="physical_resources")
    name = models.CharField(max_length=255)
    resource_type = models.CharField(max_length=32, choices=ResourceTypes.choices, default=ResourceTypes.STAFF)
    linked_user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="scheduled_resources",
    )
    is_active = models.BooleanField(default=True)
    profession = models.CharField(max_length=120, blank=True)
    public_description = models.TextField(blank=True)
    contact_phone = models.CharField(max_length=32, blank=True)
    retired_at = models.DateTimeField(null=True, blank=True)
    archived_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["name"]
        indexes = [
            models.Index(fields=["business", "linked_user"], name="sched_res_bus_user_idx"),
        ]

    def __str__(self):
        return self.name


class WorkingHours(models.Model):
    business = models.ForeignKey(Business, on_delete=models.CASCADE, related_name="working_hours")
    resource = models.ForeignKey(Resource, on_delete=models.CASCADE, null=True, blank=True, related_name="working_hours")
    weekday = models.PositiveSmallIntegerField()
    start_time = models.TimeField()
    end_time = models.TimeField()
    is_day_off = models.BooleanField(default=False)

    class Meta:
        ordering = ["weekday", "start_time"]
        constraints = [
            models.UniqueConstraint(fields=["business", "resource", "weekday"], name="unique_working_hours_per_resource_day"),
            models.UniqueConstraint(
                fields=["business", "weekday"],
                condition=models.Q(resource__isnull=True),
                name="unique_business_working_hours_day",
            ),
        ]

    def __str__(self):
        target = self.resource or self.business
        return f"{target}: {self.weekday} {self.start_time}-{self.end_time}"


class ScheduleException(TimeStampedModel):
    business = models.ForeignKey(Business, on_delete=models.CASCADE, related_name="schedule_exceptions")
    resource = models.ForeignKey(Resource, on_delete=models.CASCADE, related_name="schedule_exceptions")
    date = models.DateField()
    start_time = models.TimeField()
    end_time = models.TimeField()
    is_day_off = models.BooleanField(default=False)

    class Meta:
        ordering = ["date", "id"]
        constraints = [
            models.UniqueConstraint(fields=["resource", "date"], name="unique_resource_schedule_date"),
            models.CheckConstraint(condition=models.Q(start_time__lt=models.F("end_time")), name="schedule_exception_time_order"),
        ]


class Appointment(TimeStampedModel):
    class BookingColors(models.TextChoices):
        DEFAULT = "", "By status"
        BLUE = "blue", "Blue"
        GREEN = "green", "Green"
        ORANGE = "orange", "Orange"
        PURPLE = "purple", "Purple"

    class Statuses(models.TextChoices):
        CREATED = "created", "Created"
        CONFIRMED = "confirmed", "Confirmed"
        CANCELLED = "cancelled", "Cancelled"
        RESCHEDULED = "rescheduled", "Rescheduled"
        COMPLETED = "completed", "Completed"
        NO_SHOW = "no_show", "No show"

    class Sources(models.TextChoices):
        WEBSITE = "website", "Website"
        TELEGRAM = "telegram", "Telegram"
        WHATSAPP = "whatsapp", "WhatsApp"
        INSTAGRAM = "instagram", "Instagram"
        MANUAL = "manual", "Manual"
        BOT = "bot", "Bot"

    business = models.ForeignKey(Business, on_delete=models.CASCADE, related_name="appointments")
    branch = models.ForeignKey("branches.Branch", on_delete=models.PROTECT, null=True, blank=True, related_name="appointments")
    branch_name = models.CharField(max_length=255, blank=True)
    branch_address = models.TextField(blank=True)
    booked_price = models.DecimalField(max_digits=10, decimal_places=2, null=True, blank=True)
    booked_duration_minutes = models.PositiveIntegerField(null=True, blank=True)
    client = models.ForeignKey(Client, on_delete=models.PROTECT, related_name="appointments")
    lead = models.ForeignKey(Lead, on_delete=models.SET_NULL, null=True, blank=True, related_name="appointments")
    responsible_user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="coordinated_appointments")
    source_conversation = models.ForeignKey("bots.BotConversation", on_delete=models.SET_NULL, null=True, blank=True, related_name="originated_appointments")
    service = models.ForeignKey(Service, on_delete=models.PROTECT, related_name="appointments", null=True, blank=True)
    booking_reason = models.CharField(max_length=255, blank=True, default="")
    booking_source = models.CharField(max_length=255, blank=True, default="")
    booking_first_visit = models.BooleanField(default=False)
    booking_referrer = models.CharField(max_length=255, blank=True, default="")
    booking_curator = models.ForeignKey("businesses.BusinessMember", on_delete=models.SET_NULL, null=True,
                                       blank=True, related_name="curated_bookings")
    booking_inviter = models.ForeignKey(Client, on_delete=models.SET_NULL, null=True, blank=True,
                                       related_name="referred_bookings")
    booking_color = models.CharField(max_length=8, choices=BookingColors.choices, blank=True, default="")
    resource = models.ForeignKey(Resource, on_delete=models.SET_NULL, null=True, blank=True, related_name="appointments")
    second_resource = models.ForeignKey(Resource, on_delete=models.PROTECT, null=True, blank=True, related_name="secondary_appointments")
    second_room = models.ForeignKey(Resource, on_delete=models.PROTECT, null=True, blank=True, related_name="secondary_room_appointments")
    booking_assistant = models.ForeignKey("businesses.BusinessMember", on_delete=models.PROTECT, null=True, blank=True,
                                          related_name="booked_assistant_appointments")
    booking_reminder = models.JSONField(default=dict, blank=True)
    start_at = models.DateTimeField()
    end_at = models.DateTimeField()
    status = models.CharField(max_length=32, choices=Statuses.choices, default=Statuses.CREATED)
    source = models.CharField(max_length=32, choices=Sources.choices, default=Sources.MANUAL)
    notes = models.TextField(blank=True)
    is_archived = models.BooleanField(default=False)
    archived_at = models.DateTimeField(null=True, blank=True)
    archived_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="archived_appointments",
    )
    archive_reason = models.TextField(blank=True)

    class Meta:
        ordering = ["-start_at"]
        indexes = [
            models.Index(fields=["business", "start_at", "end_at"]),
            models.Index(fields=["resource", "start_at", "end_at"]),
            models.Index(fields=["business", "is_archived", "start_at"]),
            models.Index(fields=["business", "lead", "status"]),
            models.Index(fields=["business", "created_at"]),
        ]

    def __str__(self):
        return f"{self.client} at {self.start_at}"


class DentalBookingOption(TimeStampedModel):
    class Kinds(models.TextChoices):
        SOURCE = "source", "Source"
        REASON = "reason", "Reason"
        REFERRER = "referrer", "Referrer"
        PATIENT_STATUS = "status", "Patient status"

    business = models.ForeignKey(Business, on_delete=models.CASCADE)
    kind = models.CharField(max_length=8, choices=Kinds.choices)
    label = models.CharField(max_length=255)
    normalized_label = models.CharField(max_length=765, editable=False)

    class Meta:
        ordering = ["label", "id"]
        constraints = [models.UniqueConstraint(fields=["business", "kind", "normalized_label"],
                                                name="dental_booking_option_unique")]


class AppointmentBookingPreparation(models.Model):
    class Kind(models.TextChoices):
        PAYMENT = "payment"
        MATERIALS = "materials"
        TEMPLATE = "template"

    token = models.UUIDField(primary_key=True, editable=False)
    appointment = models.ForeignKey(Appointment, on_delete=models.CASCADE)
    prepared_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True)
    kind = models.CharField(max_length=12, choices=Kind.choices)
    payload = models.JSONField()

    class Meta:
        constraints = [models.UniqueConstraint(fields=["appointment", "kind"], name="booking_preparation_appointment_kind")]


class AppointmentResource(models.Model):
    appointment = models.ForeignKey(Appointment, on_delete=models.CASCADE, related_name="reserved_resources")
    resource = models.ForeignKey(Resource, on_delete=models.PROTECT, related_name="reservations")
    resource_name = models.CharField(max_length=255)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["appointment", "resource"], name="appointment_resource_unique")]


class VisitPlan(TimeStampedModel):
    business = models.ForeignKey(Business, on_delete=models.PROTECT, related_name="visit_plans")
    client = models.ForeignKey(Client, on_delete=models.PROTECT, related_name="visit_plans")
    responsible_user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="coordinated_visit_plans")
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="created_visit_plans")
    revision = models.PositiveIntegerField(default=1)
    is_archived = models.BooleanField(default=False)
    archived_at = models.DateTimeField(null=True, blank=True)
    archived_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="archived_visit_plans")
    archive_reason = models.TextField(blank=True)
    terminated_at = models.DateTimeField(null=True, blank=True)
    terminated_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="terminated_visit_plans")
    termination_reason = models.TextField(blank=True)

    class Meta:
        ordering = ["-created_at", "-id"]
        indexes = [models.Index(fields=["business", "client", "is_archived"], name="visit_plan_client_idx")]


class VisitPlanStep(TimeStampedModel):
    plan = models.ForeignKey(VisitPlan, on_delete=models.PROTECT, related_name="steps")
    position = models.PositiveIntegerField()
    service = models.ForeignKey(Service, on_delete=models.PROTECT, related_name="visit_plan_steps")
    branch = models.ForeignKey("branches.Branch", on_delete=models.PROTECT, null=True, blank=True, related_name="visit_plan_steps")
    resource = models.ForeignKey(Resource, on_delete=models.PROTECT, null=True, blank=True, related_name="visit_plan_steps")
    responsible_user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True, related_name="visit_plan_step_overrides")
    appointment = models.OneToOneField(Appointment, on_delete=models.PROTECT, null=True, blank=True, related_name="visit_plan_step")
    removed_at = models.DateTimeField(null=True, blank=True)
    refusal_reason = models.TextField(blank=True)
    rebooked_from = models.OneToOneField("self", on_delete=models.PROTECT, null=True, blank=True, related_name="rebooked_as")

    class Meta:
        ordering = ["position", "id"]
        constraints = [models.UniqueConstraint(fields=["plan", "position"], name="visit_plan_step_position_uniq")]


class AppointmentMessageSetting(TimeStampedModel):
    class Scenarios(models.TextChoices):
        CONFIRMATION = "confirmation", "Confirmation"
        REMINDER = "reminder", "Reminder"
        THANK_YOU = "thank_you", "Thank you"

    class ChannelPolicies(models.TextChoices):
        AUTO = "auto", "Auto"
        TELEGRAM = "telegram", "Telegram"
        WHATSAPP = "whatsapp", "WhatsApp"
        EMAIL = "email", "Email"
        SMS = "sms", "SMS"
        SYSTEM = "system", "System"

    business = models.ForeignKey(Business, on_delete=models.CASCADE, related_name="appointment_message_settings")
    scenario = models.CharField(max_length=32, choices=Scenarios.choices)
    label = models.CharField(max_length=120)
    is_enabled = models.BooleanField(default=True)
    is_custom = models.BooleanField(default=False)
    offset_minutes = models.IntegerField()
    channel_policy = models.CharField(max_length=32, choices=ChannelPolicies.choices, default=ChannelPolicies.AUTO)
    template_text = models.TextField()

    class Meta:
        ordering = ["scenario"]
        constraints = [
            models.UniqueConstraint(fields=["business", "scenario"], condition=models.Q(is_custom=False), name="unique_appointment_message_scenario"),
            models.CheckConstraint(condition=models.Q(is_custom=False) | models.Q(is_enabled=False), name="custom_appointment_message_is_draft"),
        ]

    def __str__(self):
        return f"{self.business}: {self.scenario}"


class WaitlistEntry(TimeStampedModel):
    business = models.ForeignKey(Business, on_delete=models.PROTECT)
    branch = models.ForeignKey("branches.Branch", on_delete=models.PROTECT)
    client = models.ForeignKey(Client, on_delete=models.PROTECT)
    service = models.ForeignKey(Service, on_delete=models.PROTECT)
    resource = models.ForeignKey(Resource, on_delete=models.PROTECT, null=True, blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    from_date = models.DateField()
    to_date = models.DateField()
    from_time = models.TimeField(null=True, blank=True)
    to_time = models.TimeField(null=True, blank=True)
    closed_at = models.DateTimeField(null=True, blank=True)
    appointment = models.ForeignKey(Appointment, on_delete=models.PROTECT, null=True, blank=True,
                                    related_name="waitlist_entries")

    class Meta:
        indexes = [models.Index(fields=["business", "branch", "service", "closed_at"], name="waitlist_match_idx")]
        constraints = [
            models.UniqueConstraint(fields=["business", "branch", "client", "service"], condition=models.Q(closed_at__isnull=True),
                                    name="waitlist_active_patient_service"),
            models.CheckConstraint(condition=models.Q(to_date__gte=models.F("from_date")), name="waitlist_date_order"),
            models.CheckConstraint(condition=(models.Q(from_time__isnull=True, to_time__isnull=True) |
                models.Q(from_time__isnull=False, to_time__isnull=False, from_time__lt=models.F("to_time"))), name="waitlist_time_order"),
            models.CheckConstraint(condition=models.Q(appointment__isnull=True) | models.Q(closed_at__isnull=False),
                                   name="waitlist_booking_closes_entry"),
        ]


class WaitlistOffer(TimeStampedModel):
    class States(models.TextChoices):
        OFFERED = "offered", "Awaiting response"
        ACCEPTED = "accepted", "Consent recorded"
        CLOSED = "closed", "Closed"
        BOOKED = "booked", "Booked"

    class Channels(models.TextChoices):
        PHONE = "phone", "Phone"
        MESSAGE = "message", "Message"
        IN_PERSON = "in_person", "In person"

    entry = models.ForeignKey(WaitlistEntry, on_delete=models.PROTECT, related_name="offers")
    cancelled_visit = models.ForeignKey(Appointment, on_delete=models.PROTECT, related_name="waitlist_offers")
    source_appointment = models.ForeignKey(Appointment, on_delete=models.PROTECT, null=True, blank=True,
                                           related_name="waitlist_move_offers")
    source_updated_at = models.DateTimeField(null=True, blank=True)
    source_start_at = models.DateTimeField(null=True, blank=True)
    room = models.ForeignKey(Resource, on_delete=models.PROTECT, null=True, blank=True)
    starts_at = models.DateTimeField()
    ends_at = models.DateTimeField()
    price = models.DecimalField(max_digits=10, decimal_places=2, null=True)
    state = models.CharField(max_length=12, choices=States.choices, default=States.OFFERED)
    offered_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="made_waitlist_offers")
    consent_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True,
                                   related_name="recorded_waitlist_consents")
    consent_at = models.DateTimeField(null=True, blank=True)
    consent_channel = models.CharField(max_length=12, choices=Channels.choices, blank=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["entry", "cancelled_visit"], name="waitlist_offer_once"),
            models.UniqueConstraint(fields=["cancelled_visit"], condition=models.Q(state__in=["offered", "accepted"]),
                                    name="waitlist_one_active_slot"),
            models.UniqueConstraint(fields=["entry"], condition=models.Q(state__in=["offered", "accepted"]),
                                    name="waitlist_one_active_entry"),
            models.CheckConstraint(condition=models.Q(ends_at__gt=models.F("starts_at")), name="waitlist_offer_interval"),
            models.CheckConstraint(condition=(
                models.Q(source_appointment__isnull=True, source_updated_at__isnull=True, source_start_at__isnull=True) |
                models.Q(source_appointment__isnull=False, source_updated_at__isnull=False, source_start_at__gt=models.F("starts_at"),
                         source_start_at__isnull=False)), name="waitlist_move_snapshot"),
            models.CheckConstraint(condition=(~models.Q(state__in=["accepted", "booked"]) |
                models.Q(consent_at__isnull=False, consent_by__isnull=False, consent_channel__in=["phone", "message", "in_person"])),
                name="waitlist_requires_consent"),
        ]
