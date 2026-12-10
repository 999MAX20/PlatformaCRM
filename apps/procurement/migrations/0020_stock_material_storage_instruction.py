import django.db.models.deletion
from django.db import migrations, models


def preserve_storage_instructions(apps, schema_editor):
    instructions = apps.get_model("procurement", "StockMaterialStorageInstruction")
    if instructions.objects.using(schema_editor.connection.alias).exists():
        raise RuntimeError("Cannot remove saved stock material storage instructions.")


class Migration(migrations.Migration):
    dependencies = [("procurement", "0019_stock_material_gtin")]
    operations = [
        migrations.CreateModel(
            name="StockMaterialStorageInstruction",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("instructions", models.CharField(blank=True, max_length=500)),
                ("source", models.CharField(blank=True, max_length=160)),
                ("revision", models.PositiveIntegerField(default=1)),
                ("material", models.OneToOneField(on_delete=django.db.models.deletion.PROTECT,
                    related_name="storage_instruction", to="procurement.stockmaterial")),
            ],
        ),
        migrations.RunPython(migrations.RunPython.noop, preserve_storage_instructions),
    ]
