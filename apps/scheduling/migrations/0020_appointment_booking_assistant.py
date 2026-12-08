import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("scheduling", "0019_appointment_booking_details"),
    ]

    operations = [
        migrations.AddField(
            model_name="appointment",
            name="booking_assistant",
            field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.PROTECT,
                                    related_name="booked_assistant_appointments", to="businesses.businessmember"),
        ),
    ]
