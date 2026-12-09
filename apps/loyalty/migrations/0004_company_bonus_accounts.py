import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models


def protect_prepared_accounts(apps, schema_editor):
    if apps.get_model("loyalty", "CompanyBonusAccount").objects.using(schema_editor.connection.alias).exists():
        raise RuntimeError("Rollback would remove prepared company bonus accounts.")


class Migration(migrations.Migration):
    dependencies = [
        ("loyalty", "0003_program_draft_expiry"),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.CreateModel(
            name="CompanyBonusAccount",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("prepared_in_revision", models.PositiveIntegerField()),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("beneficiary", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT,
                                                 related_name="company_bonus_accounts", to="businesses.business")),
                ("created_by", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, to=settings.AUTH_USER_MODEL)),
                ("program", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT,
                                             related_name="company_accounts", to="loyalty.loyaltyprogram")),
            ],
            options={
                "constraints": [
                    models.UniqueConstraint(fields=("program", "beneficiary"), name="loyalty_company_account_unique"),
                    models.CheckConstraint(condition=models.Q(prepared_in_revision__gte=1),
                                           name="loyalty_company_account_positive_revision"),
                ],
            },
        ),
        migrations.RunPython(migrations.RunPython.noop, protect_prepared_accounts),
    ]
