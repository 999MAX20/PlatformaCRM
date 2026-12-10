from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("branches", "0007_schedule_effective_date")]

    operations = [
        migrations.AlterField(
            model_name="specialistabsence",
            name="reason",
            field=models.CharField(
                choices=[("unavailable", "Unavailable"), ("vacation", "Vacation"), ("sick", "Sick"),
                         ("maintenance", "Maintenance"), ("repair", "Repair")],
                default="unavailable",
                max_length=24,
            ),
        ),
    ]
