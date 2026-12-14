"""The employee editor is the sole writer. Legacy records below are audit fixtures."""
from types import SimpleNamespace
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.db import transaction
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.branches.models import Branch, BranchAccess
from apps.businesses.individual_crm_access import change_employee_access
from apps.businesses.models import Business, BusinessCapability, BusinessMember, BusinessRole
from apps.businesses.serializers import BusinessRoleSerializer
from apps.core.domain_errors import InvalidTransition
from apps.core.models import AuditLog
from .models import MedicalRoleAssignment
from .role_access import assert_medical_role_permission
from .role_basis import record_role_reason, validate_role_reason
from .tests_patient_services import key


@override_settings(MEDICAL_DATA_KEYS={"test": key(7)}, MEDICAL_DATA_ACTIVE_KEY_ID="test",
                   MEDICAL_IDENTITY_INDEX_KEY=key(8))
class MedicalRoleServiceTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        users = get_user_model()
        cls.owner = users.objects.create_user(username="medical-command-owner", email="medical-command-owner@example.test")
        cls.employee = users.objects.create_user(username="medical-command-user", email="medical-command-user@example.test")
        cls.other = users.objects.create_user(username="medical-command-other", email="medical-command-other@example.test")
        cls.business = Business.objects.create(owner=cls.owner, name="Synthetic clinic", slug="medical-commands",
            business_type="dentistry", profile_key="dentistry", profile_version=2, profile_assigned_at=timezone.now())
        for key in ("medical_records", "clients", "appointments"):
            BusinessCapability.objects.create(business=cls.business, module_key=key, is_enabled=True)
        cls.crm_role = BusinessRole.objects.create(business=cls.business, name="CRM specialist")
        cls.member = BusinessMember.objects.create(business=cls.business, user=cls.employee,
                                                   business_role=cls.crm_role, role="specialist")
        cls.branch = Branch.objects.create(business=cls.business, name="Synthetic branch")
        cls.crm_branches = BranchAccess.objects.create(member=cls.member, all_branches=False)
        cls.crm_branches.branches.add(cls.branch)
        cls.rules = [{"resource": "medical_records", "action": "view", "scope": "own"}]

    def define(self):
        return BusinessRole.objects.create(business=self.business, name="Historical", preset_key="medical_doctor"), False

    @transaction.atomic
    def assign(self, role, reason="Historical decision", **kwargs):
        validate_role_reason(reason, required=True)
        item, created = MedicalRoleAssignment.objects.get_or_create(member=self.member, defaults={
            "business_role": role, "kind": "doctor", "granted_by": self.owner})
        if not created:
            item.revision += 1
            item.revoked_at = None
            item.save()
        item.branches.add(self.branch)
        record_role_reason(business=self.business, assignment=item, actor=self.owner, action="grant", reason=reason)
        return item, False

    @transaction.atomic
    def revoke(self, assignment, reason="Historical revocation", **kwargs):
        validate_role_reason(reason, required=True)
        assignment.revision += 1
        assignment.revoked_at = timezone.now()
        assignment.save()
        record_role_reason(business=self.business, assignment=assignment, actor=self.owner, action="revoke", reason=reason)
        return assignment, False

    def change(self, actor=None, **options):
        request = SimpleNamespace(user=actor or self.owner, META={})
        return change_employee_access(request, self.member, **{
            "expected_updated_at": self.member.updated_at, "staff_position": "doctor",
            "cells": self.rules, **options})

    def test_exact_grant_does_not_create_a_second_role_or_change_the_legacy_one(self):
        member = self.change()
        grant = assert_medical_role_permission(self.employee, self.business, "medical_records", "view")
        self.assertEqual(grant.member_id, member.pk)
        self.assertEqual(member.business_role_id, self.crm_role.pk)
        self.assertFalse(MedicalRoleAssignment.objects.exists())
        self.assertEqual(BusinessRole.objects.filter(business=self.business).count(), 1)
        self.assertEqual(list(member.branch_access.branches.all()), [self.branch])

    def test_revoke_then_stale_request_cannot_restore_rights(self):
        member = self.change()
        self.change(expected_updated_at=member.updated_at, cells=[dict(self.rules[0], scope="none")])
        with self.assertRaises(InvalidTransition):
            self.change()
        with self.assertRaises(PermissionDenied):
            assert_medical_role_permission(self.employee, self.business, "medical_records", "view")

    def test_repeated_current_grant_is_a_noop_and_audited_once(self):
        member = self.change()
        current = self.change(expected_updated_at=member.updated_at)
        self.assertEqual(current.updated_at, member.updated_at)
        event = AuditLog.objects.get(metadata__operation="employee_access")
        self.assertEqual(event.metadata["cells"], self.rules)
        self.assertNotIn(self.employee.email, str(event.metadata))

    def test_audit_failure_rolls_back_grant_and_revocation(self):
        for scope in ("own", "none"):
            with self.subTest(scope=scope):
                self.member.refresh_from_db()
                previous = self.member.crm_access
                with patch("apps.businesses.individual_crm_access.write_audit_log", side_effect=RuntimeError("Audit")):
                    with self.assertRaises(RuntimeError):
                        self.change(cells=[dict(self.rules[0], scope=scope)])
                self.member.refresh_from_db()
                self.assertEqual(self.member.crm_access, previous)
                self.change()

    def test_current_owner_only_no_self_grant_or_inactive_target(self):
        for actor in (self.employee, self.other):
            with self.assertRaises(PermissionDenied):
                self.change(actor=actor)
        Business.objects.filter(pk=self.business.pk).update(owner=self.other)
        with self.assertRaises(PermissionDenied):
            self.change()
        BusinessMember.objects.filter(pk=self.member.pk).update(is_active=False)
        with self.assertRaises(PermissionDenied):
            self.change(actor=self.other)

    def test_invalid_position_action_pairs_are_rejected(self):
        for position, resource, action in (("administrator", "medical_records", "view"),
                ("assistant", "medical_documents", "sign"), ("doctor", "medical_documents", "approve"),
                ("accountant", "medical_patients", "view"), ("accountant", "clients", "view")):
            with self.subTest(position=position, action=action), self.assertRaises(ValidationError):
                self.change(staff_position=position, cells=[{"resource": resource, "action": action, "scope": "business"}])
        self.member.refresh_from_db()
        self.assertFalse(self.member.crm_access)

    def test_generic_role_editor_cannot_change_medical_definition(self):
        role, _ = self.define()
        serializer = BusinessRoleSerializer(instance=role, data={"preset_key": "medical_head"}, partial=True)
        self.assertFalse(serializer.is_valid())
        serializer = BusinessRoleSerializer(instance=self.crm_role, data={"preset_key": "medical_doctor"}, partial=True)
        self.assertFalse(serializer.is_valid())

    def test_generic_role_save_rechecks_reserved_preset_after_validation(self):
        serializer = BusinessRoleSerializer(instance=self.crm_role, data={"is_active": False}, partial=True)
        self.assertTrue(serializer.is_valid(), serializer.errors)
        BusinessRole.objects.filter(pk=self.crm_role.pk).update(preset_key="medical_doctor")
        with self.assertRaises(ValidationError):
            serializer.save()
        self.crm_role.refresh_from_db()
        self.assertTrue(self.crm_role.is_active)
