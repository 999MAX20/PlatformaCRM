"""Per-doctor read grants. These grants are never interpreted as CRM write access."""

from django.db.models import Q
from rest_framework import serializers

from .models import BusinessMember, StaffPosition


COLLEAGUE_SECTIONS = ("appointments", "payments", "medical_records")


class ColleagueAccessRow(serializers.Serializer):
    member_id = serializers.IntegerField(min_value=1, max_value=2**63 - 1)
    appointments = serializers.BooleanField(default=False)
    payments = serializers.BooleanField(default=False)
    medical_records = serializers.BooleanField(default=False)


class ColleagueAccessField(serializers.ListSerializer):
    def __init__(self, **kwargs):
        super().__init__(child=ColleagueAccessRow(), max_length=200, **kwargs)

    def validate(self, rows):
        ids = {row["member_id"] for row in rows}
        if len(ids) != len(rows) or any(not any(row[key] for key in COLLEAGUE_SECTIONS) for row in rows):
            raise serializers.ValidationError("Select distinct colleagues with at least one read permission.")
        return sorted(rows, key=lambda row: row["member_id"])


def active_colleague_doctors(business):
    from apps.medical.role_access import with_current_medical_kind

    members = BusinessMember.objects.filter(
        business=business, is_active=True, user__is_active=True, user__is_superuser=False,
    ).exclude(user__role__in=("platform_admin", "platform_manager"))
    return with_current_medical_kind(members).filter(
        Q(staff_position=StaffPosition.DOCTOR) |
        Q(staff_position="", current_medical_kind__in=("doctor", "head")),
    )


def available_colleague_access(business, rows, *, employee_id=None):
    if business.business_type != "dentistry" or not rows:
        return []
    ids = set(active_colleague_doctors(business).filter(
        pk__in=[row["member_id"] for row in rows],
    ).exclude(pk=employee_id).values_list("pk", flat=True))
    return [row for row in rows if row["member_id"] in ids]


def validate_colleague_access(business, rows, *, employee_id=None):
    if len(available_colleague_access(business, rows, employee_id=employee_id)) != len(rows):
        raise serializers.ValidationError({"colleague_access": "Select active doctors of this clinic other than the recipient."})
