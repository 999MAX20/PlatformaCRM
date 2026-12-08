from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("clients", "0005_client_source_attribution")]
    operations = [migrations.AddField(
        model_name="client", name="booking_contacts", field=models.JSONField(blank=True, default=dict),
    )]
