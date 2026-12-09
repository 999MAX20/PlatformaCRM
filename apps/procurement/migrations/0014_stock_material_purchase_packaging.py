from django.db import migrations, models
import django.db.models.deletion


def prevent_removing_purchase_packaging(apps, schema_editor):
    packaging = apps.get_model("procurement", "StockMaterialPurchasePackaging")
    if packaging.objects.using(schema_editor.connection.alias).exists():
        raise RuntimeError("Cannot remove configured purchase packaging or its revisions.")


class Migration(migrations.Migration):
    dependencies = [("procurement", "0013_stock_external_authority")]

    operations = [
        migrations.CreateModel(
            name="StockMaterialPurchasePackaging",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("units_per_package", models.DecimalField(decimal_places=3, max_digits=12, null=True)),
                ("revision", models.PositiveIntegerField(default=1)),
                ("material", models.OneToOneField(on_delete=django.db.models.deletion.PROTECT,
                    related_name="purchase_packaging", to="procurement.stockmaterial")),
            ],
            options={"constraints": [models.CheckConstraint(
                condition=models.Q(units_per_package__gt=0) | models.Q(units_per_package__isnull=True),
                name="stock_purchase_package_positive",
            )]},
        ),
        migrations.RunPython(migrations.RunPython.noop, prevent_removing_purchase_packaging),
    ]
