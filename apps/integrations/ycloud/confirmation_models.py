import uuid

from django.db import models


class YCloudVisitConfirmation(models.Model):
    """A single durable request tied to the visit version shown to the recipient."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    notification = models.OneToOneField("notifications.Notification", on_delete=models.CASCADE, related_name="ycloud_confirmation")
    connection = models.ForeignKey("integrations.YCloudConnection", on_delete=models.PROTECT)
    setup_revision = models.CharField(max_length=64)
    appointment_revision = models.DateTimeField()
    recipient = models.CharField(max_length=32)
    provider_id = models.CharField(max_length=255, blank=True)
    wamid = models.CharField(max_length=255, blank=True)
    state = models.CharField(max_length=24, default="submitting")
    responded_at = models.DateTimeField(null=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["connection", "provider_id"], condition=~models.Q(provider_id=""), name="unique_ycloud_visit_provider_id"),
            models.UniqueConstraint(fields=["connection", "wamid"], condition=~models.Q(wamid=""), name="unique_ycloud_visit_wamid"),
        ]
