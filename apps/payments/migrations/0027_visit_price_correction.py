import django.db.models.deletion
import django.utils.timezone
from django.conf import settings
from django.db import migrations, models
from django.db.migrations.exceptions import IrreversibleError


def protect_price_corrections(apps, schema_editor):
    correction = apps.get_model("payments", "VisitPriceCorrection")
    if correction.objects.using(schema_editor.connection.alias).exists():
        raise IrreversibleError("Preserve recorded visit price corrections and roll forward.")


class Migration(migrations.Migration):
    dependencies = [
        ("branches", "0008_equipment_absence_reasons"),
        ("businesses", "0021_colleague_access"),
        ("medical", "0069_dental_record_numbers"),
        ("payments", "0026_received_payment_remainder"),
        ("scheduling", "0023_booking_reference_fields"),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.CreateModel(
            name="VisitPriceCorrection",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("previous_total", models.DecimalField(decimal_places=2, max_digits=14)),
                ("new_total", models.DecimalField(decimal_places=2, max_digits=14)),
                ("reason", models.CharField(max_length=500)),
                ("created_at", models.DateTimeField(default=django.utils.timezone.now)),
                ("actor", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, to=settings.AUTH_USER_MODEL)),
                ("calculation", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT,
                                                  related_name="price_corrections", to="payments.visitcalculation")),
            ],
        ),
        migrations.RemoveConstraint(
            model_name="financialevent", name="finance_event_source_matches_kind",
        ),
        migrations.AlterField(
            model_name="financialevent",
            name="kind",
            field=models.CharField(max_length=24, choices=[
                ("receipt", "Manual receipt"),
                ("refund", "Manual refund"),
                ("expense", "Manual cash expense"),
                ("charge", "Recognized visit charge"),
                ("booked_charge", "Recognized booked visit price"),
                ("plan_charge", "Recognized plan visit charge"),
                ("plan_charge_reversal", "Reversed plan visit charge"),
                ("visit_price_reduction", "Reduced standalone visit charge"),
                ("allocation", "Applied advance"),
                ("allocation_reversal", "Reversed applied advance"),
            ]),
        ),
        migrations.AddField(
            model_name="financialevent",
            name="visit_price_correction",
            field=models.OneToOneField(null=True, on_delete=django.db.models.deletion.PROTECT,
                                       to="payments.visitpricecorrection"),
        ),
        migrations.AddConstraint(
            model_name="financialevent",
            constraint=models.CheckConstraint(
                name="finance_event_source_matches_kind",
                condition=(
                    models.Q(kind__in=("receipt", "refund"), payment__isnull=False, calculation__isnull=True,
                             allocation__isnull=True, plan_step__isnull=True, completion_correction__isnull=True,
                             service_ended_at__isnull=True, amount__gt=0)
                    | models.Q(kind="charge", payment__isnull=True, calculation__isnull=False,
                               allocation__isnull=True, plan_step__isnull=True, completion_correction__isnull=True,
                               service_ended_at__isnull=False, amount__gte=0)
                    | models.Q(kind="booked_charge", payment__isnull=True, calculation__isnull=True,
                               allocation__isnull=True, plan_step__isnull=True, completion_correction__isnull=True,
                               service_ended_at__isnull=False, amount__gte=0)
                    | models.Q(kind__in=("allocation", "allocation_reversal"), payment__isnull=True,
                               calculation__isnull=True, allocation__isnull=False, plan_step__isnull=True,
                               completion_correction__isnull=True, service_ended_at__isnull=True, amount__gt=0)
                    | models.Q(kind="plan_charge", payment__isnull=True, calculation__isnull=True,
                               allocation__isnull=True, plan_step__isnull=False, completion_correction__isnull=True,
                               service_ended_at__isnull=False, amount__gte=0)
                    | models.Q(kind="plan_charge_reversal", payment__isnull=True, calculation__isnull=True,
                               allocation__isnull=True, plan_step__isnull=True, completion_correction__isnull=False,
                               service_ended_at__isnull=False, amount__gte=0)
                    | models.Q(kind="visit_price_reduction", payment__isnull=True, calculation__isnull=True,
                               allocation__isnull=True, plan_step__isnull=True, completion_correction__isnull=True,
                               service_ended_at__isnull=False, amount__gt=0)
                    | models.Q(kind="expense", expense__isnull=False, branch__isnull=False, payment__isnull=True,
                               calculation__isnull=True, allocation__isnull=True, plan_step__isnull=True,
                               completion_correction__isnull=True, service_ended_at__isnull=True, amount__gt=0)
                ),
            ),
        ),
        migrations.AddConstraint(
            model_name="financialevent",
            constraint=models.CheckConstraint(
                name="finance_visit_reduction_matches_kind",
                condition=models.Q(kind="visit_price_reduction", visit_price_correction__isnull=False)
                | (~models.Q(kind="visit_price_reduction") & models.Q(visit_price_correction__isnull=True)),
            ),
        ),
        migrations.AddConstraint(
            model_name="visitpricecorrection",
            constraint=models.CheckConstraint(
                condition=models.Q(new_total__gte=0, new_total__lt=models.F("previous_total")) & ~models.Q(reason=""),
                name="visit_price_correction_reduces_total",
            ),
        ),
        migrations.RunPython(migrations.RunPython.noop, protect_price_corrections),
    ]
