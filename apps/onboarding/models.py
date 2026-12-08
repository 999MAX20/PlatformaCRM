from django.conf import settings
from django.db import models


class FormyProgress(models.Model):
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    business = models.ForeignKey("businesses.Business", on_delete=models.CASCADE)
    version = models.PositiveSmallIntegerField(default=1)
    welcome_pending = models.BooleanField(default=False)
    step = models.CharField(max_length=32, blank=True)
    lessons = models.JSONField(default=list)

    class Meta:
        constraints = [models.UniqueConstraint(
            fields=("user", "business", "version"), name="formy_progress_user_business_version",
        )]
