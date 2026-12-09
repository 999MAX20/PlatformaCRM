from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from unittest import skipUnless
from unittest.mock import patch
from uuid import uuid4

from django.contrib.auth import get_user_model
from django.db import close_old_connections, connection, connections
from django.test import TestCase, TransactionTestCase
from rest_framework.test import APIClient

from apps.analytics.tests_manual_finance import SelectedFinancialSourceFixtures
from apps.businesses.models import BusinessMember
from apps.core.models import AuditLog

from .models import FinancialEvent, Payment
from .payroll_terms_models import PayrollFixedTermsDraft


class FixedTermsFixture(SelectedFinancialSourceFixtures):
    url = "/api/payroll/fixed-terms/"

    def setUp(self):
        super().setUp()
        self.employee, self.namesake = [
            BusinessMember.objects.create(
                business=self.business,
                user=get_user_model().objects.create_user(username=f"synthetic-payroll-{number}",
                    email=f"synthetic-payroll-{number}@example.test", full_name="Same synthetic employee"),
                role=BusinessMember.Roles.SPECIALIST,
            )
            for number in (1, 2)
        ]
        self.scope = {"business": self.business.pk, "member": self.employee.pk}
        self.proposal = {"expected_revision": 0, "fixed_amount": "200000.00", "basis": "gross",
                         "effective_on": "2027-01-01", "reason": "Synthetic fixed terms"}

    def save_terms(self, *, key=None, api=None, **changes):
        return (api or self.api).post(self.url, self.scope | self.proposal | changes,
            format="json", HTTP_IDEMPOTENCY_KEY=key or uuid4().hex)


class PayrollFixedTermsTests(FixedTermsFixture, TestCase):
    def test_versions_fixed_amount_and_exact_employee_without_money_events(self):
        empty = self.api.get(self.url, self.scope)
        self.assertEqual((empty.status_code, empty.data["current_revision"], empty.data["items"]), (200, 0, []))
        token = "synthetic-payroll-original"
        first = self.save_terms(key=token)
        self.assertEqual(first.status_code, 201, first.data)
        self.assertEqual((first.data["fixed_amount"], first.data["basis"], first.data["revision"]),
                         ("200000.00", "gross", 1))
        self.assertEqual(self.save_terms(key=token).data, first.data)
        self.assertEqual(self.save_terms().status_code, 409)
        other = self.save_terms(member=self.namesake.pk, fixed_amount="130000")
        self.assertEqual(other.status_code, 201, other.data)
        revision = self.save_terms(expected_revision=1, fixed_amount="210000", basis="net", reason="Updated synthetic terms")
        self.assertEqual(revision.status_code, 201, revision.data)
        current = self.api.get(self.url, self.scope).data
        self.assertEqual(current["current_revision"], 2)
        self.assertEqual(current["items"], [revision.data, first.data])
        self.assertEqual(self.api.get(self.url, self.scope | {"before": 2}).data["items"], [first.data])
        self.assertEqual(self.api.get(self.url, self.scope | {"member": self.namesake.pk}).data["items"], [other.data])

        audit = AuditLog.objects.filter(business=self.business, metadata__kind="payroll_fixed_terms_draft")
        self.assertEqual(audit.count(), 3)
        self.assertTrue(all(set(row.metadata) == {"kind", "member", "revision"} for row in audit))
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())

    def test_permission_revision_validation_and_inactive_employee(self):
        foreign = BusinessMember.objects.get(business=self.other_business, user=self.other_owner)
        self.assertEqual(self.api.get(self.url, self.scope | {"member": foreign.pk}).status_code, 404)
        self.assertEqual(self.save_terms(member=foreign.pk).status_code, 404)
        invalid = ({"basis": "unknown"}, {"fixed_amount": "-1"}, {"fixed_amount": "5.005"}, {"reason": " "})
        for changes in invalid:
            with self.subTest(changes=changes):
                self.assertEqual(self.save_terms(**changes).status_code, 400)

        key = "old-owner-command"
        self.assertEqual(self.save_terms(key=key).status_code, 201)
        self.api.force_authenticate(self.employee.user)
        self.assertEqual(self.api.get(self.url, self.scope).status_code, 403)
        grants = {"payments": {"view": "business", "manage": "business"}, "clients": {"view": "business"}}
        manager = BusinessMember.objects.create(business=self.business, user=self.other_owner,
            role=BusinessMember.Roles.MANAGER, crm_access=grants)
        self.api.force_authenticate(manager.user)
        self.assertEqual(self.api.get(self.url, self.scope).status_code, 403)
        self.assertEqual(self.save_terms(key=key).status_code, 403)
        self.api.force_authenticate(self.owner)
        self.employee.is_active = False
        self.employee.save(update_fields=["is_active"])
        readonly = self.api.get(self.url, self.scope)
        self.assertEqual(readonly.status_code, 200, readonly.data)
        self.assertFalse(readonly.data["can_edit"])
        self.assertEqual(self.save_terms(key=key).status_code, 409)
        self.assertEqual(PayrollFixedTermsDraft.objects.count(), 1)

    def test_failed_audit_rolls_back_draft_and_retry_succeeds(self):
        key = "synthetic-payroll-retry"
        self.api.raise_request_exception = False
        with patch("apps.payments.payroll_terms.write_actor_audit_log", side_effect=RuntimeError("Audit unavailable")):
            self.assertEqual(self.save_terms(key=key).status_code, 500)
        self.assertFalse(PayrollFixedTermsDraft.objects.exists())
        self.assertEqual(self.save_terms(key=key).status_code, 201)


@skipUnless(connection.vendor == "postgresql", "Requires PostgreSQL row locking")
class ConcurrentPayrollFixedTermsTests(FixedTermsFixture, TransactionTestCase):
    def test_two_keys_cannot_create_same_employee_version(self):
        start = Barrier(2, timeout=12)

        def send(key):
            close_old_connections()
            try:
                api = APIClient()
                api.force_authenticate(self.owner)
                start.wait()
                return self.save_terms(api=api, key=key).status_code
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            statuses = sorted(pool.map(send, ("concurrent-fixed-1", "concurrent-fixed-2")))
        self.assertEqual(statuses, [201, 409])
        self.assertEqual(PayrollFixedTermsDraft.objects.count(), 1)
