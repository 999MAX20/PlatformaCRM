from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):
    dependencies = [("procurement", "0010_stock_receipt_posting")]

    operations = [
        migrations.CreateModel(
            name="StockReceiptSupplier",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("name", models.CharField(max_length=80)),
                ("movement", models.OneToOneField(on_delete=django.db.models.deletion.PROTECT,
                                                   related_name="receipt_supplier", to="procurement.stockmovement")),
            ],
        ),
    ]
