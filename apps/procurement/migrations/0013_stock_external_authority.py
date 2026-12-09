from django.db import migrations, models
import django.db.models.deletion


def prevent_removing_active_stock_authority(apps, schema_editor):
    authority = apps.get_model("procurement", "StockExternalAuthority")
    if authority.objects.using(schema_editor.connection.alias).exists():
        raise RuntimeError("Cannot remove active external stock authority records.")


class Migration(migrations.Migration):
    dependencies = [("procurement", "0012_stock_material_lot_requirements")]

    operations = [
        migrations.CreateModel(
            name="StockExternalAuthority",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("business", models.OneToOneField(on_delete=django.db.models.deletion.PROTECT,
                                                   related_name="stock_external_authority", to="businesses.business")),
            ],
        ),
        migrations.RunPython(migrations.RunPython.noop, prevent_removing_active_stock_authority),
    ]
