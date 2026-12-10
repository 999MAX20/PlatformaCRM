import django.db.models.deletion
from django.db import migrations, models


def preserve_gtin_details(apps, schema_editor):
    details = apps.get_model("procurement", "StockMaterialGTIN")
    if details.objects.using(schema_editor.connection.alias).exists():
        raise RuntimeError("Cannot remove saved stock material GTIN details.")


class Migration(migrations.Migration):
    dependencies = [("procurement", "0018_stock_material_manufacturer")]
    operations = [
        migrations.CreateModel(
            name="StockMaterialGTIN",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("number", models.CharField(blank=True, db_index=True, max_length=14)),
                ("revision", models.PositiveIntegerField(default=1)),
                ("material", models.OneToOneField(on_delete=django.db.models.deletion.PROTECT,
                    related_name="gtin_details", to="procurement.stockmaterial")),
            ],
        ),
        migrations.RunPython(migrations.RunPython.noop, preserve_gtin_details),
    ]
