from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("businesses", "0016_business_profile")]

    operations = [
        migrations.AddField(
            model_name="businessinvitation",
            name="branch_access",
            field=models.JSONField(blank=True, default=None, null=True),
        ),
    ]
