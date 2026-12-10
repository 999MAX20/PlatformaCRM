import django.db.models.deletion
from django.db import migrations, models
from django.db.migrations.exceptions import IrreversibleError


def protect_recorded_advances(apps, schema_editor):
    payment = apps.get_model("payments", "Payment")
    if payment.objects.using(schema_editor.connection.alias).filter(advance_branch__isnull=False).exists():
        raise IrreversibleError("Cannot remove the branch from recorded patient advances.")


class Migration(migrations.Migration):
    dependencies = [("payments", "0022_reconciliation_input_origin")]

    operations = [
        migrations.AddField(
            model_name="payment", name="advance_branch",
            field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.PROTECT,
                                    related_name="patient_advance_payments", to="branches.branch"),
        ),
        migrations.AddConstraint(
            model_name="payment",
            constraint=models.CheckConstraint(condition=(models.Q(advance_branch__isnull=True) |
                (models.Q(deal__isnull=True, appointment__isnull=True) &
                 (models.Q(kind="refund") | models.Q(plan__isnull=True)))), name="payment_patient_advance_standalone"),
        ),
        migrations.RunPython(migrations.RunPython.noop, protect_recorded_advances),
    ]
