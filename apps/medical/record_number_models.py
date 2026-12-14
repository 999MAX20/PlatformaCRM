from django.conf import settings
from django.db import models


class DentalRecordReservation(models.Model):
    """Clinic allocation ledger. A linked record closes the reservation, even on import."""

    business = models.ForeignKey("businesses.Business", on_delete=models.PROTECT)
    patient = models.ForeignKey("medical.PatientProfile", on_delete=models.PROTECT)
    sequence = models.PositiveBigIntegerField()
    number = models.CharField(max_length=64)
    reserved_at = models.DateTimeField(auto_now_add=True)
    reserved_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    # Retain both the original allocation and the final, possibly imported number.
    record = models.OneToOneField("medical.DentalMedicalRecord", on_delete=models.PROTECT,
                                  null=True, related_name="reservation")

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["business", "sequence"], name="med_reservation_sequence"),
            models.UniqueConstraint(fields=["business", "number"], name="med_reservation_number"),
            models.UniqueConstraint(fields=["business", "patient"], condition=models.Q(record__isnull=True),
                                    name="med_reservation_pending"),
            models.CheckConstraint(condition=models.Q(sequence__gt=0) & ~models.Q(number=""),
                                   name="med_reservation_valid"),
        ]
