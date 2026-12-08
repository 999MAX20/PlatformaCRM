from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("scheduling", "0015_plan_termination")]

    operations = [
        migrations.AddField(
            model_name="appointmentmessagesetting", name="is_custom", field=models.BooleanField(default=False),
        ),
        migrations.RemoveConstraint(
            model_name="appointmentmessagesetting", name="unique_appointment_message_scenario",
        ),
        migrations.AddConstraint(
            model_name="appointmentmessagesetting",
            constraint=models.UniqueConstraint(
                fields=("business", "scenario"), condition=models.Q(is_custom=False),
                name="unique_appointment_message_scenario",
            ),
        ),
        migrations.AddConstraint(
            model_name="appointmentmessagesetting",
            constraint=models.CheckConstraint(
                condition=models.Q(is_custom=False) | models.Q(is_enabled=False),
                name="custom_appointment_message_is_draft",
            ),
        ),
    ]
