import django.db.models.deletion
from django.db import migrations, models


def preserve_branch_limits(apps, schema_editor):
    limits = apps.get_model("procurement", "StockMaterialBranchLimits")
    if limits.objects.using(schema_editor.connection.alias).exists():
        raise RuntimeError("Cannot remove saved stock material branch limits.")


class Migration(migrations.Migration):
    dependencies = [("procurement", "0016_stock_material_labels")]
    operations = [
        migrations.CreateModel(
            name="StockMaterialBranchLimits",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("minimum", models.DecimalField(decimal_places=3, max_digits=12, null=True)),
                ("maximum", models.DecimalField(decimal_places=3, max_digits=12, null=True)),
                ("revision", models.PositiveIntegerField(default=1)),
                ("branch", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, to="branches.branch")),
                ("material", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="branch_limits",
                    to="procurement.stockmaterial")),
            ],
            options={"constraints": [
                models.UniqueConstraint(fields=("material", "branch"), name="stock_material_branch_limits_unique"),
                models.CheckConstraint(condition=(
                    (models.Q(minimum__isnull=True) | models.Q(minimum__gte=0))
                    & (models.Q(maximum__isnull=True) | models.Q(maximum__gte=0))
                    & (models.Q(minimum__isnull=True) | models.Q(maximum__isnull=True)
                       | models.Q(minimum__lte=models.F("maximum")))
                ), name="stock_material_branch_limits_valid"),
            ]},
        ),
        migrations.RunPython(migrations.RunPython.noop, preserve_branch_limits),
    ]
