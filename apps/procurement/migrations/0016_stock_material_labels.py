import uuid

import django.db.models.deletion
from django.db import migrations, models


def preserve_issued_labels(apps, schema_editor):
    labels = apps.get_model("procurement", "StockMaterialLabel")
    if labels.objects.using(schema_editor.connection.alias).exists():
        raise RuntimeError("Cannot remove issued stock material labels.")


class Migration(migrations.Migration):
    dependencies = [("procurement", "0015_stock_transfer_receipt_parts")]
    operations = [
        migrations.CreateModel(
            name="StockMaterialLabel",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("code", models.UUIDField(default=uuid.uuid4, editable=False, unique=True)),
                ("material", models.OneToOneField(on_delete=django.db.models.deletion.PROTECT,
                    related_name="internal_label", to="procurement.stockmaterial")),
            ],
        ),
        migrations.RunPython(migrations.RunPython.noop, preserve_issued_labels),
    ]
