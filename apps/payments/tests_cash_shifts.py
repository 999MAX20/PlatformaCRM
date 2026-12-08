from decimal import Decimal
from unittest.mock import patch
from uuid import uuid4

from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.branches.models import Branch, BranchAccess
from apps.businesses.models import Business, BusinessMember
from apps.clients.models import Client
from apps.core.models import AuditLog
from apps.scheduling.models import Appointment

from .cash_models import CashShift, CashShiftPayment
from .models import Payment


@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class CashShiftTests(TestCase):
    client_class = APIClient
    root = "/api/cash-shifts/"

    @classmethod
    def setUpTestData(cls):
        cls.owner = User.objects.create_user(username="cash-owner", email="cash-owner@example.test")
        cls.cashier = User.objects.create_user(username="cashier", email="cashier@example.test")
        cls.business = Business.objects.create(name="Clinic", slug="cash-clinic", owner=cls.owner, business_type="dentistry")
        cls.main = Branch.objects.create(business=cls.business, name="First")
        cls.second = Branch.objects.create(business=cls.business, name="Second")
        cls.patient = Client.objects.create(business=cls.business, full_name="Cash patient")
        now = timezone.now()
        cls.visit = Appointment.objects.create(business=cls.business, client=cls.patient, branch=cls.main,
                                               start_at=now, end_at=now + timezone.timedelta(minutes=15))
        cls.member = BusinessMember.objects.create(business=cls.business, user=cls.cashier, role="manager",
            crm_access={"payments": {"view": "business", "create": "business"},
                        "clients": {"view": "business"}, "billing": {"view": "business"}})
        BranchAccess.objects.create(member=cls.member).branches.add(cls.main)

    def setUp(self):
        self.client.force_authenticate(self.owner)
        self.scope = {"business": self.business.pk}

    def command(self, action="", *, expected=200, key=None, **data):
        result = self.client.post(self.root + action, self.scope | data, format="json",
                                  HTTP_IDEMPOTENCY_KEY=key or str(uuid4()))
        self.assertEqual(result.status_code, expected, result.data)
        return result.data

    def open(self, *, count="50.00", branch=None):
        register = self.command("register/", name="Front drawer", branch_id=(branch or self.main).pk, expected=201)
        shift = self.command(register_id=register["id"], opening_amount=count, expected=201, key="open-shift")
        self.assertEqual(self.command(register_id=register["id"], opening_amount=count, expected=201, key="open-shift"), shift)
        return shift

    def payment(self, amount, *, visit=None, original=None, method="cash"):
        return Payment.objects.create(business=self.business, client=self.patient, appointment=visit or self.visit,
            kind="refund" if original else "receipt", original=original, method=method, amount=Decimal(amount),
            currency="KZT", submission_id=uuid4(), request_hash="fixture", created_by=self.owner, occurred_at=timezone.now())

    def test_single_shift_confirmation_and_no_second_cash_post(self):
        shift = self.open()
        shift_url = f"{shift['id']}/"
        self.command(register_id=shift["register"]["id"], opening_amount="50", expected=409)
        receipt = self.payment("32.00")
        opening = CashShift.objects.get(pk=shift["id"]).opened_at
        Payment.objects.filter(pk=receipt.pk).update(occurred_at=opening.replace(second=0, microsecond=0))
        refund = self.payment("7.00", original=receipt)
        self.payment("105", method="card")
        self.command(shift_url + "count/", counted_amount="75", revision=1, expected=409)
        self.client.force_authenticate(self.cashier)
        link = self.command(shift_url + "link/", payment_id=receipt.pk, revision=1, key="receipt-once")
        self.assertEqual(self.command(shift_url + "link/", payment_id=receipt.pk, revision=1, key="receipt-once"), link)
        self.command(shift_url + "link/", payment_id=receipt.pk, revision=2, expected=400)
        link = self.command(shift_url + "link/", payment_id=refund.pk, revision=2)
        self.assertEqual(Decimal(link["expected_amount"]), Decimal("75.00"))
        self.command(shift_url + "count/", counted_amount="74.50", revision=3, expected=400)
        counted = self.command(shift_url + "count/", counted_amount="74.50", reason="Confirmed cash difference", revision=3)
        self.assertEqual(counted["state"], "review")
        self.assertEqual(counted["difference"], "-0.50")
        self.command(shift_url + "confirm/", revision=4, expected=403)
        self.client.force_authenticate(self.owner)
        closed = self.command(shift_url + "confirm/", revision=4, key="confirm-once")
        self.assertEqual(closed["state"], "closed")
        self.assertEqual(self.command(shift_url + "confirm/", revision=4, key="confirm-once"), closed)
        self.assertEqual(Payment.objects.count(), 3)
        self.assertEqual(CashShiftPayment.objects.count(), 2)
        summary = self.client.get(self.root, self.scope)
        self.assertEqual(summary.status_code, 200, summary.data)
        self.assertEqual(Decimal(summary.data["shifts"][0]["expected_amount"]), Decimal(75))
        self.assertTrue(AuditLog.objects.filter(business=self.business, metadata__kind="cash_shift_discrepancy_confirmed").exists())
        self.command(register_id=shift["register"]["id"], opening_amount="74.50", expected=201)

    def test_replay_requires_current_branch_access_and_inaccessible_payments_are_rejected(self):
        shift = self.open()
        foreign = User.objects.create_user(username="cash-foreign", email="cash-foreign@example.test")
        self.client.force_authenticate(foreign)
        self.assertEqual(self.client.get(self.root, self.scope).status_code, 403)
        self.client.force_authenticate(self.cashier)
        receipt = self.payment("13")
        other_visit = Appointment.objects.create(business=self.business, branch=self.second, client=self.patient,
            start_at=self.visit.start_at, end_at=self.visit.end_at)
        other_payment = self.payment("77", visit=other_visit)
        self.command(f"{shift['id']}/link/", payment_id=other_payment.pk, revision=1, expected=400)
        self.command(f"{shift['id']}/link/", payment_id=receipt.pk, revision=1, key="scoped-link")
        BranchAccess.objects.get(member=self.member).branches.set([self.second])
        self.command(f"{shift['id']}/link/", payment_id=receipt.pk, revision=1, key="scoped-link", expected=404)
        self.assertEqual(self.client.get(f"{self.root}{shift['id']}/", self.scope).status_code, 404)

    def test_equal_count_closes_immediately_and_audit_failure_rolls_back(self):
        shift = self.open()
        with patch("apps.payments.cash_shifts.write_actor_audit_log", side_effect=RuntimeError("Audit unavailable")):
            self.command(f"{shift['id']}/count/", counted_amount="50", revision=1, expected=500)
        self.assertEqual(CashShift.objects.get(pk=shift["id"]).state, CashShift.States.OPEN)
        closed = self.command(f"{shift['id']}/count/", counted_amount="50", revision=1)
        self.assertEqual(closed["state"], "closed")
        self.assertEqual(Decimal(closed["difference"]), 0)
