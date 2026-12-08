import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("ai_core", "0009_interface_voice_conversations"),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.CreateModel(
            name="FormyInboxSchedule",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("local_time", models.TimeField()),
                ("next_run_at", models.DateTimeField(db_index=True, null=True)),
                ("business", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE,
                    related_name="formy_inbox_schedules", to="businesses.business")),
                ("user", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE,
                    related_name="formy_inbox_schedules", to=settings.AUTH_USER_MODEL)),
            ],
            options={"constraints": [models.UniqueConstraint(fields=("business", "user"),
                name="formy_inbox_schedule_per_user")]},
        ),
    ]
