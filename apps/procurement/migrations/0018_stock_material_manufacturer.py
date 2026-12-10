import django.db.models.deletion
from django.db import migrations, models


def preserve_manufacturer_details(apps, schema_editor):
    details = apps.get_model("procurement", "StockMaterialManufacturer")
    if details.objects.using(schema_editor.connection.alias).exists():
        raise RuntimeError("Cannot remove saved stock material manufacturer details.")


class Migration(migrations.Migration):
    dependencies = [("procurement", "0017_stock_material_branch_limits")]
    operations = [
        migrations.CreateModel(
            name="StockMaterialManufacturer",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("name", models.CharField(blank=True, max_length=120)),
                ("article", models.CharField(blank=True, max_length=80)),
                ("revision", models.PositiveIntegerField(default=1)),
                ("material", models.OneToOneField(on_delete=django.db.models.deletion.PROTECT,
                    related_name="manufacturer_details", to="procurement.stockmaterial")),
            ],
        ),
        migrations.RunPython(migrations.RunPython.noop, preserve_manufacturer_details),
    ]
