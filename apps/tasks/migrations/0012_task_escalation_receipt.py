import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("tasks", "0011_task_specialist_task_waiting_reason_and_more")]

    operations = [
        migrations.CreateModel(
            name="TaskEscalationReceipt",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("due_at", models.DateTimeField()),
                ("level", models.CharField(max_length=8)),
                ("task", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, to="tasks.task")),
            ],
            options={"constraints": [models.UniqueConstraint(fields=("task", "due_at", "level"),
                                                              name="unique_task_due_escalation")]},
        ),
    ]
