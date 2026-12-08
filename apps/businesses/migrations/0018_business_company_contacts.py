from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("businesses", "0017_businessinvitation_branch_access")]

    operations = [
        migrations.AddField(model_name="business", name="contact_email", field=models.EmailField(blank=True, max_length=254)),
        migrations.AddField(model_name="business", name="website", field=models.URLField(blank=True)),
    ]
