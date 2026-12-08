from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("businesses", "0019_individual_crm_access")]

    operations = [
        migrations.AddField(
            model_name=model_name,
            name="staff_position",
            field=models.CharField(blank=True, choices=[
                ("administrator", "Administrator"), ("doctor", "Doctor"), ("assistant", "Assistant"),
            ], default="", max_length=16),
        )
        for model_name in ("businessmember", "businessinvitation")
    ]
