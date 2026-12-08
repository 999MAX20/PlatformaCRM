from django.conf import settings
from django.db import models

from .form_057_categories import FILLING_GRAPHS


class Form057Draft(models.Model):
    business = models.ForeignKey("businesses.Business", on_delete=models.PROTECT)
    doctor = models.ForeignKey("businesses.BusinessMember", on_delete=models.PROTECT)
    branches = models.ManyToManyField("branches.Branch")
    branch_count = models.PositiveIntegerField()
    date_from = models.DateField()
    date_to = models.DateField()
    doctor_name = models.CharField(max_length=255)
    branch_names = models.JSONField()
    snapshot = models.CharField(max_length=64)
    pdf_encrypted = models.TextField(editable=False)
    sha256 = models.CharField(max_length=64, editable=False)
    created_at = models.DateTimeField()

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["business", "snapshot"], name="medical_form057_snapshot_unique"),
            models.CheckConstraint(condition=models.Q(date_to__gte=models.F("date_from")), name="medical_form057_period"),
            models.CheckConstraint(condition=models.Q(branch_count__gt=0), name="medical_form057_branches"),
        ]
        indexes = [models.Index(fields=["business", "-id"], name="medical_form057_history")]


class Form057CatalogRevision(models.Model):
    service = models.ForeignKey("services.Service", on_delete=models.PROTECT)
    indication = models.CharField(max_length=24, blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        indexes = [models.Index(fields=["service", "-id"], name="medical_057_catalog_history")]
        constraints = [models.CheckConstraint(condition=models.Q(indication__in=("", *FILLING_GRAPHS)),
                                               name="medical_057_catalog_indication")]


class Form057PreventionLink(models.Model):
    version = models.OneToOneField("medical.MedicalEncounterRevision", on_delete=models.PROTECT)
    needs_sanation = models.BooleanField(default=False)
    completion_of = models.ForeignKey("medical.MedicalEncounter", on_delete=models.PROTECT, null=True)

    class Meta:
        constraints = [models.CheckConstraint(
            condition=models.Q(needs_sanation=True) | models.Q(completion_of__isnull=False),
            name="medical_057_prevention_link")]


class Form057CourseEvent(models.Model):
    version = models.ForeignKey("medical.MedicalEncounterRevision", on_delete=models.PROTECT)
    position = models.PositiveSmallIntegerField()
    state = models.CharField(max_length=16)
    source = models.ForeignKey("self", on_delete=models.PROTECT, null=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["version", "position"], name="medical_057_course_position"),
            models.UniqueConstraint(fields=["version", "source"], name="medical_057_course_source"),
            models.CheckConstraint(
                condition=(models.Q(state__in=["started", "completed_here"], source__isnull=True)
                           | models.Q(state__in=["continued", "completed"], source__isnull=False)),
                name="medical_057_course_state"),
        ]


class Form057OrthodonticEnrollment(models.Model):
    patient = models.OneToOneField("medical.PatientProfile", on_delete=models.PROTECT)
    version = models.OneToOneField("medical.MedicalEncounterRevision", on_delete=models.PROTECT)
