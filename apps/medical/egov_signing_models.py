import uuid

from django.conf import settings
from django.db import models


class MedicalEgovSigningAttempt(models.Model):
    class State(models.TextChoices):
        INVITED = "invited", "Invited"
        STARTING = "starting", "Starting"
        PENDING = "pending", "Pending"
        CANCELLING = "cancelling", "Cancelling"
        SIGNED = "signed", "Signed"
        CANCELLED = "cancelled", "Cancelled"
        EXPIRED = "expired", "Expired"
        REJECTED = "rejected", "Rejected"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    artifact = models.ForeignKey("medical.MedicalDocumentArtifact", on_delete=models.PROTECT)
    submission = models.ForeignKey("medical.MedicalDocumentReviewTransition", on_delete=models.PROTECT)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    command_digest = models.CharField(max_length=64, editable=False)
    token_hash = models.CharField(max_length=64, unique=True, null=True, editable=False)
    invite_encrypted = models.TextField(blank=True, editable=False)
    access_basis = models.JSONField(default=dict, editable=False)
    identity_failures = models.PositiveSmallIntegerField(default=0)
    previewed = models.BooleanField(default=False)
    next_check_at = models.DateTimeField(null=True, db_index=True)
    sms_attempted_at = models.DateTimeField(null=True)
    sms_sent_at = models.DateTimeField(null=True)
    document_sha256 = models.CharField(max_length=64, editable=False)
    document_state_revision = models.PositiveIntegerField()
    patient_revision = models.PositiveIntegerField()
    state = models.CharField(max_length=12, choices=State.choices, default=State.STARTING)
    launch_encrypted = models.TextField(blank=True, editable=False)
    evidence_encrypted = models.TextField(blank=True, editable=False)
    started_at = models.DateTimeField()
    expires_at = models.DateTimeField()
    ended_at = models.DateTimeField(null=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["submission", "command_digest"], name="medical_egov_command_unique"),
            models.UniqueConstraint(
                fields=["submission"], condition=models.Q(state__in=["invited", "starting", "pending", "cancelling", "signed"]),
                name="medical_egov_current_unique",
            ),
            models.CheckConstraint(condition=models.Q(expires_at__gt=models.F("started_at")),
                                   name="medical_egov_expiry"),
            models.CheckConstraint(
                condition=(models.Q(state__in=["invited", "starting", "pending", "cancelling"], ended_at__isnull=True)
                           | models.Q(state__in=["signed", "cancelled", "expired", "rejected"], ended_at__isnull=False)),
                name="medical_egov_end_time",
            ),
            models.CheckConstraint(
                condition=(models.Q(state="signed") & ~models.Q(evidence_encrypted="")
                           | ~models.Q(state="signed") & models.Q(evidence_encrypted="")),
                name="medical_egov_signed_proof",
            ),
        ]
