import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models


def preserve_kit_versions(apps, schema_editor):
    versions = apps.get_model("procurement", "StockServiceKitVersion")
    if versions.objects.using(schema_editor.connection.alias).exists():
        raise RuntimeError("Cannot remove saved stock service kit versions.")


class Migration(migrations.Migration):
    dependencies = [
        ("procurement", "0020_stock_material_storage_instruction"),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]
    operations = [
        migrations.CreateModel(
            name="StockServiceKitVersion",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("revision", models.PositiveIntegerField()),
                ("name", models.CharField(max_length=120)),
                ("lines", models.JSONField()),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("author", models.ForeignKey(null=True, on_delete=django.db.models.deletion.SET_NULL,
                    to=settings.AUTH_USER_MODEL)),
                ("branch", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, to="branches.branch")),
                ("service", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, to="services.service")),
            ],
            options={"constraints": [
                models.UniqueConstraint(fields=("branch", "service", "revision"), name="stock_service_kit_revision"),
            ]},
        ),
        migrations.RunPython(migrations.RunPython.noop, preserve_kit_versions),
    ]
