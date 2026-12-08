from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("notifications", "0008_medical_notification_categories")]
    operations = [migrations.AddField(
        model_name="notification", name="event_code",
        field=models.CharField(max_length=64, blank=True, default="", editable=False),
    )]
