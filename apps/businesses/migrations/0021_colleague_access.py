from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("businesses", "0020_staff_position")]

    operations = [
        migrations.AddField(
            model_name="businessmember", name="colleague_access",
            field=models.JSONField(blank=True, default=list),
        ),
        migrations.AddField(
            model_name="businessinvitation", name="colleague_access",
            field=models.JSONField(blank=True, default=list),
        ),
    ]
