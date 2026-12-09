import django.db.models.deletion
from django.db import migrations, models


def preserve_confirmed_parts(apps, schema_editor):
    parts = apps.get_model("procurement", "StockTransferReceiptPart")
    if parts.objects.using(schema_editor.connection.alias).exists():
        raise RuntimeError("Cannot remove links to confirmed partial stock receipts.")


class Migration(migrations.Migration):
    dependencies = [("procurement", "0014_stock_material_purchase_packaging")]
    operations = [
        migrations.CreateModel(
            name="StockTransferReceiptPart",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("movement", models.OneToOneField(on_delete=django.db.models.deletion.PROTECT,
                    related_name="transfer_receipt_part", to="procurement.stockmovement")),
                ("transfer", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT,
                    related_name="receipt_parts", to="procurement.stocktransfer")),
            ],
        ),
        migrations.RunPython(migrations.RunPython.noop, preserve_confirmed_parts),
    ]
