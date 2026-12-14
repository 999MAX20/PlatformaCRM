"""Keep appointment invitations attached to the employee, independent of old roles."""
from django.db import migrations, models
from django.db.migrations.exceptions import IrreversibleError


def transfer_invitations(apps, schema_editor):
    db = schema_editor.connection.alias
    invitations = apps.get_model("medical", "AppointmentAssistant").objects.using(db)
    for item in invitations.select_related("assignment__member").iterator(chunk_size=250):
        member = item.assignment.member
        if member.business_id != item.business_id:
            raise RuntimeError("Assistant invitation belongs to another clinic.")
        invitations.filter(pk=item.pk).update(assistant_id=member.pk)
    if schema_editor.connection.vendor == "postgresql":
        # Drain deferred FK events before tightening the new column.
        schema_editor.execute("SET CONSTRAINTS ALL IMMEDIATE")


def guard_reverse(apps, schema_editor):
    invitations = apps.get_model("medical", "AppointmentAssistant").objects.using(schema_editor.connection.alias)
    if invitations.filter(assignment__isnull=True).exists():
        raise IrreversibleError("New assistant invitations cannot be mapped to legacy medical roles.")


class Migration(migrations.Migration):
    dependencies = [
        ("businesses", "0022_dental_employee_permissions"),
        ("medical", "0069_dental_record_numbers"),
    ]
    operations = [
        migrations.AddField(model_name="appointmentassistant", name="assistant",
            field=models.ForeignKey(null=True, on_delete=models.PROTECT, related_name="assistant_invitations",
                                    to="businesses.businessmember")),
        migrations.AlterField(model_name="appointmentassistant", name="assignment",
            field=models.ForeignKey(null=True, editable=False, on_delete=models.PROTECT,
                                    related_name="assistant_invitations", to="medical.medicalroleassignment")),
        migrations.RunPython(transfer_invitations, guard_reverse),
        migrations.AlterField(model_name="appointmentassistant", name="assistant",
            field=models.ForeignKey(on_delete=models.PROTECT, related_name="assistant_invitations",
                                    to="businesses.businessmember")),
        migrations.RemoveConstraint(model_name="appointmentassistant", name="medical_assistant_open"),
        migrations.AddConstraint(model_name="appointmentassistant",
            constraint=models.UniqueConstraint(fields=["appointment", "assistant"],
                condition=models.Q(state__in=["pending", "active"]), name="medical_assistant_open")),
    ]
