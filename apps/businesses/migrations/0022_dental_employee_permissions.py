"""One-time conversion. Old clinical grants and their audit records stay immutable."""
from django.db import migrations, models
from django.db.models import F
from django.utils import timezone


# Frozen intersection of the old action ceilings and the new individual catalog.
DOCTOR = {
    "medical_patients": ("view", "create", "update", "approve"),
    "medical_records": ("view", "create", "update", "manage"),
    "medical_documents": ("view", "create", "update", "sign", "issue", "export"),
    "medical_prescriptions": ("view", "create", "update", "sign"),
    "medical_files": ("view", "create", "export"),
    "medical_participation": ("view", "create", "update", "approve", "manage"),
}
LIMITS = {
    "doctor": DOCTOR,
    "head": {**DOCTOR, "medical_documents": (*DOCTOR["medical_documents"], "approve")},
    "reception": {"medical_patients": DOCTOR["medical_patients"], "medical_documents": ("issue",)},
    "assistant": {"medical_patients": ("view",), "medical_records": ("view", "create", "update"),
                  "medical_documents": ("create", "update"), "medical_prescriptions": ("create", "update"),
                  "medical_files": ("view", "create")},
}
POSITIONS = {"doctor": "doctor", "head": "doctor", "reception": "administrator", "assistant": "assistant"}


def transfer_employee_access(apps, schema_editor):
    db = schema_editor.connection.alias
    member = apps.get_model("businesses", "BusinessMember")
    assignment = apps.get_model("medical", "MedicalRoleAssignment")
    rules = apps.get_model("businesses", "RolePermission")
    dental = member.objects.using(db).filter(business__business_type="dentistry").exclude(
        user_id=F("business__owner_id"))
    dental.filter(role="accountant", staff_position="").update(staff_position="accountant")
    active = assignment.objects.using(db).select_related("member").filter(
        member__in=dental, business_role__is_active=True,
        business_role__business_id=F("member__business_id"), kind__in=tuple(POSITIONS),
        granted_at__lte=timezone.now(), revoked_at__isnull=True,
    ).exclude(granted_by_id=F("member__user_id"))
    for item in active.iterator(chunk_size=200):
        employee = item.member
        position = POSITIONS[item.kind]
        # A conflicting explicit job must not inherit a different clinician's powers.
        if employee.staff_position and employee.staff_position != position:
            continue
        access = dict(employee.crm_access)
        for rule in rules.objects.using(db).filter(business_role_id=item.business_role_id,
                is_allowed=True, scope__in=("own", "team", "business")):
            if rule.action in LIMITS[item.kind].get(rule.resource, ()):
                access.setdefault(rule.resource, {})[rule.action] = rule.scope
        if item.kind == "head":
            access.setdefault("medical_records", {})["supervise"] = "business"
        if not item.all_branches:
            ids = item.branches.using(db).filter(business_id=employee.business_id).order_by("pk").values_list("pk", flat=True)
            access["_clinical_limit"] = {"branches": list(ids)}
        dental.filter(pk=employee.pk).update(staff_position=position, crm_access=access, updated_at=timezone.now())


class Migration(migrations.Migration):
    dependencies = [
        ("businesses", "0021_colleague_access"),
        ("medical", "0041_appointment_assistant"),
    ]
    operations = [
        migrations.AlterField(model_name=name, name="staff_position",
            field=models.CharField(blank=True, choices=[("administrator", "Administrator"), ("doctor", "Doctor"),
                ("assistant", "Assistant"), ("accountant", "Accountant")], default="", max_length=16))
        for name in ("businessmember", "businessinvitation")
    ] + [
        # Rollback preserves direct grants. Restoring the old authorization model
        # would require reconciling any changes made after this migration.
        migrations.RunPython(transfer_employee_access, migrations.RunPython.noop),
    ]
