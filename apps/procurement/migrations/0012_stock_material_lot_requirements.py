from django.db import migrations, models
import django.db.models.deletion


def prevent_removing_active_stock_requirements(apps, schema_editor):
    requirements = apps.get_model("procurement", "StockMaterialLotRequirement")
    if requirements.objects.using(schema_editor.connection.alias).exists():
        raise RuntimeError("Cannot remove active stock material lot requirements.")


class Migration(migrations.Migration):
    dependencies = [("procurement", "0011_stock_receipt_suppliers")]

    operations = [
        migrations.CreateModel(
            name="StockMaterialLotRequirement",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("material", models.OneToOneField(on_delete=django.db.models.deletion.PROTECT,
                                                   related_name="lot_requirement", to="procurement.stockmaterial")),
            ],
        ),
        migrations.RunPython(migrations.RunPython.noop, prevent_removing_active_stock_requirements),
    ]
