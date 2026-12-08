from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("accounts", "0012_googleauthflow")]

    operations = [
        migrations.AddField(
            model_name="accountsession", name="refresh_operation_hash",
            field=models.CharField(blank=True, default="", max_length=64),
        ),
        migrations.AddField(
            model_name="accountsession", name="refresh_parent_jti",
            field=models.CharField(blank=True, default="", max_length=255),
        ),
    ]
