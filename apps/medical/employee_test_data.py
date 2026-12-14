"""Explicit conversion of pre-unification *test fixtures* to employee cells.

Only synthetic test data builders call this. No signals, auth overrides, or
role lookups during requests. A test that changes a historical fixture and
wants the same change on the employee must import that fixture again.
New tests should build BusinessMember.crm_access directly or use the team API.
"""
from importlib import import_module
from types import SimpleNamespace

from django.apps import apps
from django.contrib.auth import get_user_model
from django.db import connection

from apps.branches.models import BranchAccess
from apps.businesses.dental_access import BRANCH_LIMIT, CLINICAL_ACTIONS
from apps.businesses.models import BusinessMember
from .models import MedicalRoleAssignment


def import_employee_fixtures():
    snapshot = import_module("apps.businesses.migrations.0022_dental_employee_permissions")
    # A revoked/disabled fixture should leave no active clinical permission.
    members = BusinessMember.objects.filter(pk__in=MedicalRoleAssignment.objects.values("member_id"))
    for member in members:
        grants = {key: value for key, value in member.crm_access.items()
                  if key not in CLINICAL_ACTIONS and key != BRANCH_LIMIT}
        BusinessMember.objects.filter(pk=member.pk).update(staff_position="", crm_access=grants)
    snapshot.transfer_employee_access(apps, SimpleNamespace(connection=connection))


def ungranted_employee(business):
    """CRM administrator in the same clinic, with no clinical cells."""
    user, _ = get_user_model().objects.get_or_create(username=f"ordinary-admin-{business.pk}",
        defaults={"email": f"ordinary-admin-{business.pk}@clinic.example", "role": "staff"})
    member, _ = BusinessMember.objects.get_or_create(business=business, user=user,
        defaults={"staff_position": "administrator", "role": "admin",
                  "crm_access": {"clients": {"view": "business"}, "appointments": {"view": "business"}}})
    BranchAccess.objects.get_or_create(member=member, defaults={"all_branches": True})
    return user
