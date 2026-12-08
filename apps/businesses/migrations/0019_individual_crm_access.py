from django.db import migrations, models

from ._crm_access_0019 import snapshot


def transfer_crm_access(apps, schema_editor):
    alias = schema_editor.connection.alias
    Member = apps.get_model("businesses", "BusinessMember")
    Invitation = apps.get_model("businesses", "BusinessInvitation")
    Permission = apps.get_model("businesses", "RolePermission")
    members = Member.objects.using(alias).exclude(user_id=models.F("business__owner_id"))
    # Expired invitations can be reissued using their previous access.
    invitations = Invitation.objects.using(alias).filter(accepted_at__isnull=True)
    for queryset in (members, invitations):
        batch = []
        for record in queryset.select_related("business", "business_role").order_by("pk").iterator(chunk_size=250):
            role = record.business_role
            rules = {}
            if role and role.is_active and role.business_id == record.business_id:
                rows = Permission.objects.using(alias).filter(business_role=role)
                rules = {(resource, action): scope if allowed else "none"
                         for resource, action, scope, allowed in rows.values_list("resource", "action", "scope", "is_allowed")}
            if role and role.business_id != record.business_id:
                # Invalid historical references must not confer access to either tenant.
                record.crm_access = {}
            else:
                record.crm_access = snapshot(record.business.business_type, record.role, role, rules)
            batch.append(record)
            if len(batch) == 250:
                queryset.model.objects.using(alias).bulk_update(batch, ["crm_access"])
                batch.clear()
        if batch:
            queryset.model.objects.using(alias).bulk_update(batch, ["crm_access"])


def transfer_custom_field_access(apps, schema_editor):
    alias = schema_editor.connection.alias
    Field = apps.get_model("core", "CustomFieldDefinition")
    Member = apps.get_model("businesses", "BusinessMember")
    Invitation = apps.get_model("businesses", "BusinessInvitation")
    for field in Field.objects.using(alias).order_by("pk").iterator(chunk_size=250):
        permissions = dict(field.permissions_json or {})
        for action in ("view", "edit"):
            allowed_roles = permissions.get(f"{action}_roles")
            if not allowed_roles:
                continue
            permissions[f"{action}_member_ids"] = list(Member.objects.using(alias).filter(
                business_id=field.business_id, role__in=allowed_roles
            ).order_by("pk").values_list("pk", flat=True))
            pending = list(Invitation.objects.using(alias).filter(
                business_id=field.business_id, role__in=allowed_roles, accepted_at__isnull=True
            ).order_by("pk").values_list("pk", flat=True))
            if pending:
                permissions[f"{action}_invitation_ids"] = pending
        if permissions != field.permissions_json:
            Field.objects.using(alias).filter(pk=field.pk).update(permissions_json=permissions)


def transfer_routing_access(apps, schema_editor):
    alias = schema_editor.connection.alias
    Routing = apps.get_model("businesses", "RoutingPolicy")
    Member = apps.get_model("businesses", "BusinessMember")
    Invitation = apps.get_model("businesses", "BusinessInvitation")
    for policy in Routing.objects.using(alias).exclude(eligible_roles=[]).order_by("pk").iterator(chunk_size=250):
        member_ids = [
            member.pk for member in Member.objects.using(alias).filter(
                business_id=policy.business_id, role__in=policy.eligible_roles
            ) if member.user_id == policy.business.owner_id or member.crm_access.get(policy.resource, {}).get("assign") == "business"
        ]
        Routing.objects.using(alias).filter(pk=policy.pk).update(eligible_member_ids=sorted(member_ids))
        for invitation in Invitation.objects.using(alias).filter(
            business_id=policy.business_id, role__in=policy.eligible_roles, accepted_at__isnull=True,
        ):
            grants = invitation.crm_access
            if grants.get(policy.resource, {}).get("assign") == "business":
                grants.setdefault("_routing", {})[str(policy.pk)] = True
                Invitation.objects.using(alias).filter(pk=invitation.pk).update(crm_access=grants)


class Migration(migrations.Migration):
    dependencies = [("businesses", "0018_business_company_contacts"), ("core", "0008_customfielddefinition_permissions_json")]

    operations = [
        migrations.AddField(
            model_name="businessmember", name="crm_access", field=models.JSONField(blank=True, default=dict),
        ),
        migrations.AddField(
            model_name="businessinvitation", name="crm_access", field=models.JSONField(blank=True, default=dict),
        ),
        migrations.AddField(
            model_name="routingpolicy", name="eligible_member_ids", field=models.JSONField(blank=True, default=None, null=True),
        ),
        migrations.RunPython(transfer_crm_access, migrations.RunPython.noop),
        migrations.RunPython(transfer_custom_field_access, migrations.RunPython.noop),
        migrations.RunPython(transfer_routing_access, migrations.RunPython.noop),
    ]
