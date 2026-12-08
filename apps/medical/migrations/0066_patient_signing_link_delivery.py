from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("medical", "0065_patient_sms_signing")]

    operations = [
        migrations.AddField(
            model_name="medicalpatientsigninginvite",
            name="link_attempted_at",
            field=models.DateTimeField(null=True),
        ),
        migrations.AddField(
            model_name="medicalpatientsigninginvite",
            name="link_provider_accepted_at",
            field=models.DateTimeField(null=True),
        ),
    ]
