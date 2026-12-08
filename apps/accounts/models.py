import uuid

from django.contrib.auth.models import AbstractUser
from django.db import models


class User(AbstractUser):
    class Roles(models.TextChoices):
        PLATFORM_ADMIN = "platform_admin", "Platform admin"
        PLATFORM_MANAGER = "platform_manager", "Platform manager"
        BUSINESS_OWNER = "business_owner", "Business owner"
        BUSINESS_MANAGER = "business_manager", "Business manager"
        BUSINESS_OPERATOR = "business_operator", "Business operator"
        MANAGER = "manager", "Manager"
        STAFF = "staff", "Staff"

    email = models.EmailField(unique=True)
    phone = models.CharField(max_length=32, blank=True)
    full_name = models.CharField(max_length=255, blank=True)
    role = models.CharField(max_length=32, choices=Roles.choices, default=Roles.BUSINESS_OWNER)
    auth_epoch = models.PositiveBigIntegerField(default=0)

    USERNAME_FIELD = "email"
    REQUIRED_FIELDS = ["username"]

    def __str__(self):
        return self.full_name or self.email

    @property
    def is_platform_user(self):
        return self.is_superuser or self.role in {
            self.Roles.PLATFORM_ADMIN,
            self.Roles.PLATFORM_MANAGER,
        }

    @property
    def is_merchant_user(self):
        return self.role in {
            self.Roles.BUSINESS_OWNER,
            self.Roles.BUSINESS_MANAGER,
            self.Roles.BUSINESS_OPERATOR,
            self.Roles.MANAGER,
            self.Roles.STAFF,
        }

    @property
    def is_business_manager(self):
        return self.role in {self.Roles.BUSINESS_MANAGER, self.Roles.MANAGER}


class MfaDevice(models.Model):
    """The user's confirmed TOTP credential; the shared secret stays encrypted."""

    user = models.OneToOneField(User, on_delete=models.CASCADE, related_name="mfa_device")
    encrypted_secret = models.TextField()
    confirmed_at = models.DateTimeField(null=True, blank=True)
    last_used_counter = models.BigIntegerField(default=-1)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["user_id"]

    @property
    def is_confirmed(self):
        return self.confirmed_at is not None


class MfaRecoveryCode(models.Model):
    """A single-use recovery code. Only a keyed cryptographic hash is persisted."""

    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="mfa_recovery_codes")
    code_hash = models.CharField(max_length=64)
    used_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["id"]
        indexes = [models.Index(fields=["user", "used_at"])]


class MfaChallenge(models.Model):
    """Short-lived, one-time bridge between primary and second-factor auth."""

    class Purposes(models.TextChoices):
        LOGIN = "login", "Login"
        ENROLLMENT = "enrollment", "Enrollment"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="mfa_challenges")
    purpose = models.CharField(max_length=24, choices=Purposes.choices)
    token_hash = models.CharField(max_length=64, unique=True)
    expires_at = models.DateTimeField()
    consumed_at = models.DateTimeField(null=True, blank=True)
    failed_attempts = models.PositiveSmallIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["user", "purpose", "expires_at"]),
            models.Index(fields=["expires_at", "consumed_at"]),
        ]


class GoogleAuthFlow(models.Model):
    browser_hash = models.CharField(max_length=64, unique=True)
    nonce_hash = models.CharField(max_length=64)
    expires_at = models.DateTimeField(db_index=True)
    verified_at = models.DateTimeField(null=True)
    consumed_at = models.DateTimeField(null=True)
    subject = models.CharField(max_length=255, blank=True)
    email = models.EmailField(blank=True)
    full_name = models.CharField(max_length=255, blank=True)
    failed_attempts = models.PositiveSmallIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)


class SocialIdentity(models.Model):
    class Providers(models.TextChoices):
        GOOGLE = "google", "Google"
        APPLE = "apple", "Apple"

    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="social_identities")
    provider = models.CharField(max_length=32, choices=Providers.choices)
    subject = models.CharField(max_length=255)
    email = models.EmailField()
    email_verified = models.BooleanField(default=False)
    raw_claims = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["provider", "subject"], name="accounts_social_identity_provider_subject_uniq"),
        ]
        indexes = [
            models.Index(fields=["provider", "email"], name="acct_social_provider_email_idx"),
            models.Index(fields=["user", "provider"], name="acct_social_user_provider_idx"),
        ]

    def __str__(self):
        return f"{self.provider}:{self.email}"


class UserPreference(models.Model):
    class Languages(models.TextChoices):
        RU = "ru", "Russian"
        KK = "kk", "Kazakh"
        EN = "en", "English"

    class StartPages(models.TextChoices):
        DASHBOARD = "dashboard", "Dashboard"
        CONVERSATIONS = "conversations", "Conversations"
        TASKS = "tasks", "Tasks"
        CALENDAR = "calendar", "Calendar"
        LEADS = "leads", "Leads"

    user = models.OneToOneField(User, on_delete=models.CASCADE, related_name="preferences")
    language = models.CharField(max_length=8, choices=Languages.choices, default=Languages.RU)
    timezone = models.CharField(max_length=64, default="Asia/Almaty")
    start_page = models.CharField(max_length=32, choices=StartPages.choices, default=StartPages.DASHBOARD)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self):
        return f"{self.user} preferences"


class AccountSession(models.Model):
    """A browser/device session, independent of rotating JWT identifiers."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="device_sessions")
    auth_epoch = models.PositiveBigIntegerField()
    refresh_jti = models.CharField(max_length=255, unique=True)
    refresh_operation_hash = models.CharField(max_length=64, blank=True, default="")
    refresh_parent_jti = models.CharField(max_length=255, blank=True, default="")
    user_agent = models.CharField(max_length=512, blank=True)
    ip_address = models.GenericIPAddressField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    last_seen_at = models.DateTimeField()
    expires_at = models.DateTimeField()
    revoked_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        indexes = [models.Index(fields=["user", "revoked_at", "expires_at"], name="acct_session_active_idx")]


class EmailChangeChallenge(models.Model):
    """One pending mailbox change per user; only a keyed code hash is stored."""

    user = models.OneToOneField(User, on_delete=models.CASCADE, related_name="email_change")
    new_email = models.EmailField()
    code_hash = models.CharField(max_length=64)
    auth_epoch = models.PositiveBigIntegerField()
    expires_at = models.DateTimeField()
    failed_attempts = models.PositiveSmallIntegerField(default=0)


class UserAvatar(models.Model):
    """Small normalized image, accessible only through the authenticated me API."""

    user = models.OneToOneField(User, on_delete=models.CASCADE, related_name="account_avatar")
    image = models.BinaryField(editable=False)
    updated_at = models.DateTimeField(auto_now=True)


class AccountRecovery(models.Model):
    """Support-verified account recovery; credentials never appear in projections."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    business = models.ForeignKey("businesses.Business", on_delete=models.PROTECT)
    user = models.ForeignKey(User, on_delete=models.PROTECT, related_name="account_recoveries")
    support_case = models.ForeignKey("support.SupportCase", on_delete=models.PROTECT)
    prepared_by = models.ForeignKey(User, on_delete=models.PROTECT, related_name="prepared_recoveries")
    executed_by = models.ForeignKey(User, on_delete=models.PROTECT, null=True, related_name="executed_recoveries")
    owner = models.ForeignKey(User, on_delete=models.PROTECT, related_name="recovery_confirmations")
    owner_required = models.BooleanField()
    owner_confirmed_at = models.DateTimeField(null=True)
    owner_epoch = models.PositiveBigIntegerField()
    new_email = models.EmailField()
    revision = models.CharField(max_length=64)
    identity_required = models.BooleanField()
    verified_reference = models.CharField(max_length=500, blank=True)
    reason = models.CharField(max_length=2000)
    status = models.CharField(max_length=16, default="pending", choices=[
        ("pending", "Pending"), ("sent", "Sent"), ("completed", "Completed"),
        ("cancelled", "Cancelled"), ("declined", "Declined"),
    ])
    token_hash = models.CharField(max_length=64, blank=True)
    token_expires_at = models.DateTimeField(null=True)
    delivery_status = models.CharField(max_length=16, default="not_sent")
    last_attempt_at = models.DateTimeField(null=True)
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField()
    completed_at = models.DateTimeField(null=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["user"], condition=models.Q(status__in=["pending", "sent"]), name="one_active_account_recovery")]
