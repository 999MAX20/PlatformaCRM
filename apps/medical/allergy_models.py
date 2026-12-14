from django.db import models


class PatientAllergyProbe(models.Model):
    """Immutable patient history. The audit row identifies the clinic, author and write time."""
    patient = models.ForeignKey("medical.PatientProfile", on_delete=models.PROTECT, related_name="allergy_probes")
    revision = models.PositiveIntegerField()
    audit = models.OneToOneField("medical.MedicalAuditEvent", on_delete=models.PROTECT, related_name="allergy_probe")
    appointment = models.ForeignKey("scheduling.Appointment", on_delete=models.PROTECT, related_name="allergy_probes")
    content_encrypted = models.TextField(editable=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["patient", "revision"], name="medical_probe_revision"),
            models.CheckConstraint(condition=models.Q(revision__gte=1) & ~models.Q(content_encrypted=""),
                                   name="medical_probe_content"),
        ]
