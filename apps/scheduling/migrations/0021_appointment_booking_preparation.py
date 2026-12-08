import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("scheduling", "0020_appointment_booking_assistant"),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.CreateModel(
            name="AppointmentBookingPreparation",
            fields=[
                ("token", models.UUIDField(editable=False, primary_key=True, serialize=False)),
                ("kind", models.CharField(choices=[("payment", "Payment"), ("materials", "Materials"),
                                                    ("template", "Template")], max_length=12)),
                ("payload", models.JSONField()),
                ("appointment", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, to="scheduling.appointment")),
                ("prepared_by", models.ForeignKey(null=True, on_delete=django.db.models.deletion.SET_NULL,
                                                   to=settings.AUTH_USER_MODEL)),
            ],
            options={"constraints": [models.UniqueConstraint(fields=("appointment", "kind"),
                name="booking_preparation_appointment_kind")]},
        ),
    ]
