from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("outreach", "0003_rename_outreach_ou_busines_2f6332_idx_outreach_ou_busines_5dee11_idx_and_more")]

    operations = [
        migrations.AddField(
            model_name="outreachcampaign",
            name="workspace",
            field=models.JSONField(blank=True, editable=False, null=True),
        ),
    ]
