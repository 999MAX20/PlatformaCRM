from datetime import timedelta
from decimal import Decimal
from uuid import uuid4
from zoneinfo import ZoneInfo

from django.test import TestCase, override_settings
from django.utils import timezone

from apps.branches.models import Branch, BranchAccess
from apps.businesses.models import BusinessMember
from apps.clients.models import Client
from apps.core.models import AuditLog
from apps.payments.financial_events import record_manual_payment_event
from apps.payments.models import FinancialEvent, Payment
from apps.scheduling.models import Appointment

from .models import CustomerBonusAccount
from .tests_accounts import AccountFixture


@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class LoyaltyReceiptPreviewTests(AccountFixture, TestCase):
    def setUp(self):
        super().setUp()
        self.business.business_type = "dentistry"
        self.business.save(update_fields=["business_type"])
        self.branch = Branch.objects.create(business=self.business, name="Synthetic receipt branch")
        self.now = timezone.now()
        self.today = timezone.localdate(self.now, timezone=ZoneInfo(self.business.timezone))
        self.program = self.create(starts_on=str(self.today), ends_on=str(self.today)).data["id"]
        self.account = self.prepare(self.program, self.person).data["id"]
        self.preview_url = f"{self.url}{self.program}/customer-receipt-preview/"
        self.params = self.scope | {"account": self.account}

    def make_payment(self, amount, *, client=None, original=None, confirmed=True, linked=True, at=None):
        client = client or self.person
        at = at or self.now
        visit = Appointment.objects.create(business=self.business, branch=self.branch, client=client,
            start_at=at, end_at=at + timedelta(minutes=30)) if linked else None
        payment = Payment.objects.create(business=self.business, client=client, appointment=visit, amount=Decimal(amount),
            original=original, kind="refund" if original else "receipt", method="cash", currency="KZT", occurred_at=at,
            submission_id=uuid4(), request_hash="Synthetic loyalty evaluation")
        if confirmed:
            record_manual_payment_event(payment)
        return payment

    def result(self, payment):
        return self.api.get(self.preview_url, self.params | {"fact_id": FinancialEvent.objects.get(payment=payment).pk})

    def test_calculation_uses_confirmed_receipt_and_prepared_rule_revision(self):
        namesake = Client.objects.create(business=self.business, full_name=self.person.full_name)
        other_payment = self.make_payment("777.00", client=namesake)
        self.make_payment("333.00", confirmed=False)
        payment = self.make_payment("100.50")
        initial = self.api.get(self.preview_url, self.params)
        self.assertEqual(initial.status_code, 200, initial.data)
        self.assertEqual(initial["Cache-Control"], "private, no-store")
        self.assertEqual([row["payment"] for row in initial.data["items"]], [payment.pk])
        self.assertEqual(self.result(other_payment).status_code, 404)
        change = self.api.post(f"{self.url}{self.program}/drafts/", self.scope | {
            "expected_revision": 1, "terms": self.terms | {"value": "20.00"},
        }, format="json", HTTP_IDEMPOTENCY_KEY="revise-before-estimate")
        self.assertEqual(change.status_code, 201, change.data)
        audit_count = AuditLog.objects.count()
        response = self.result(payment)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual((response.data["state"], response.data["revision"], response.data["points"], response.data["budget"]),
                         ("estimate", 1, "12.5625", "within"))
        self.assertEqual(response.data["receipt"]["amount"], "100.50")
        self.assertEqual(response.data["receipt"]["branch"], self.branch.pk)
        self.assertEqual(self.result(payment).data, response.data)
        self.assertEqual((CustomerBonusAccount.objects.count(), FinancialEvent.objects.count(), Payment.objects.count()), (1, 2, 3))
        self.assertEqual(AuditLog.objects.count(), audit_count)

    def test_refund_unlinked_payment_and_outside_period_have_no_points_estimate(self):
        original = self.make_payment("40")
        self.make_payment("3", original=original)
        unlinked = self.make_payment("500", linked=False)
        old = self.make_payment("100", at=self.now - timedelta(days=1))
        for payment, reason in ((original, "refund"), (unlinked, "unlinked_or_plan")):
            with self.subTest(reason=reason):
                preview = self.result(payment).data
                self.assertEqual((preview["state"], preview["reason"], preview["points"]), ("review_required", reason, None))
        self.assertEqual(self.result(old).data["state"], "outside_period")

    def test_receipt_expiry_estimate_uses_source_day_and_prepared_version(self):
        own_terms = self.terms | {"starts_on": str(self.today), "ends_on": str(self.today)}
        created = self.create(**own_terms, expiry={"mode": "days", "days": 45})
        self.assertEqual(created.status_code, 201, created.data)
        program = created.data["id"]
        account = self.prepare(program, self.person)
        self.assertEqual(account.status_code, 201, account.data)
        payment = self.make_payment("100.50")
        revised = self.api.post(f"{self.url}{program}/drafts/", self.scope | {
            "expected_revision": 1, "terms": own_terms | {"expiry": {"mode": "never"}},
        }, format="json", HTTP_IDEMPOTENCY_KEY="synthetic-expiry-replacement")
        self.assertEqual(revised.status_code, 201, revised.data)
        response = self.api.get(f"{self.url}{program}/customer-receipt-preview/", self.scope | {
            "account": account.data["id"], "fact_id": FinancialEvent.objects.get(payment=payment).pk,
        })
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["expiry"], {"mode": "days", "days": 45,
                                                   "expires_on": self.today + timedelta(days=45)})
        self.assertEqual(response.data["revision"], 1)

    def test_client_settings_access_does_not_reveal_receipt_without_network_finance(self):
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.api.get(self.preview_url, self.params).status_code, 403)
        permissions = {resource: {"view": "business"} for resource in (
            "settings", "clients", "payments", "analytics", "appointments", "billing",
        )}
        member = BusinessMember.objects.create(business=self.business, user=self.other_owner,
            role=BusinessMember.Roles.ACCOUNTANT, crm_access=permissions)
        access = BranchAccess.objects.create(member=member, all_branches=True)
        allowed = self.api.get(self.preview_url, self.params)
        self.assertEqual(allowed.status_code, 200, allowed.data)
        member.crm_access["payments"] = {"view": "none"}
        member.save(update_fields=["crm_access"])
        summary = self.api.get(self.account_url(self.program), self.scope)
        self.assertEqual(summary.status_code, 200, summary.data)
        self.assertFalse(summary.data["can_preview_receipts"])
        self.assertEqual(self.api.get(self.preview_url, self.params).status_code, 403)
        access.all_branches = False
        access.save(update_fields=["all_branches"])
        self.assertEqual(self.api.get(self.preview_url, self.params).status_code, 403)
