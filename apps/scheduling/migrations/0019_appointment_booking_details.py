from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):
    dependencies = [("scheduling", "0018_waitlist_reschedule")]
    operations = [
        migrations.AddField(
            model_name="appointment", name="booking_reminder", field=models.JSONField(blank=True, default=dict),
        ),
        migrations.AddField(
            model_name="appointment", name="second_resource",
            field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.PROTECT,
                                    related_name="secondary_appointments", to="scheduling.resource"),
        ),
        migrations.AddField(
            model_name="appointment", name="second_room",
            field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.PROTECT,
                                    related_name="secondary_room_appointments", to="scheduling.resource"),
        ),
    ]
