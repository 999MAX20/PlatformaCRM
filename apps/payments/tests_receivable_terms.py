from datetime import datetime, time, timedelta
from decimal import Decimal
from unittest.mock import patch
from uuid import uuid4
from zoneinfo import ZoneInfo

from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.businesses.models import BusinessCapability
from apps.core.models import AuditLog
from apps.medical.tests_patient_services import key

from . import tests_visit_calculations as visit_fixture
from .models import FinancialEvent, Payment
from .receivable_term_models import ReceivableTermRevision
from .services import record_payment


@override_settings(DENTAL_MEDICAL_RELEASE_ENABLED=True, DENTAL_FINANCIAL_EVENTS_ENABLED=True,
                   MEDICAL_DATA_KEYS={"test": key(7)},
                   MEDICAL_DATA_ACTIVE_KEY_ID="test", MEDICAL_IDENTITY_INDEX_KEY=key(8))
class ReceivableTermTests(TestCase):
    setUpTestData = classmethod(visit_fixture.VisitCalculationTests.setUpTestData.__func__)
    client_class = APIClient

    def setUp(self):
        self.client.force_authenticate(self.owner)
        self.business.financial_source_mode = "manual"
        self.business.save(update_fields=["financial_source_mode"])
        BusinessCapability.objects.update_or_create(business=self.business, module_key="analytics",
            defaults={"is_enabled": True})
        self.scope = {"business": self.business.pk}
        result = self.client.post("/api/client-payments/visit-calculation/", self.scope | {
            "appointment": self.appointment.pk, "source_version": self.source.pk, "consent": True,
            "amounts": [{"procedure_id": item, "amount": amount}
                        for item, amount in zip(self.procedures, ("100.02", "50.01"))],
        }, format="json")
        self.assertEqual(result.status_code, 200, result.data)
        self.event = FinancialEvent.objects.get(kind=FinancialEvent.Kinds.CHARGE)
        zone = ZoneInfo(self.business.timezone)
        self.today = timezone.localdate(timezone=zone)
        self.yesterday = self.today - timedelta(days=1)
        before = datetime.combine(self.yesterday, time(hour=8), tzinfo=zone)
        FinancialEvent.objects.filter(pk=self.event.pk).update(effective_date=self.yesterday, occurred_at=before,
            service_ended_at=before, recorded_at=before)
        self.url = f"/api/receivables/{self.event.pk}/terms/"

    def save_term(self, key_value=None, **changes):
        return self.client.post(self.url, self.scope | {"expected_revision": 0, "due_date": self.yesterday.isoformat(),
            "evidence": "Synthetic patient agreement"} | changes, format="json", HTTP_IDEMPOTENCY_KEY=key_value or uuid4().hex)

    def test_agreed_date_is_versioned_and_never_rewrites_prior_age(self):
        before = self.client.get(self.url, self.scope)
        self.assertEqual(before.status_code, 200, before.data)
        self.assertIsNone(before.data["current"])
        self.assertIsNone(before.data["days_overdue"])
        self.assertTrue(before.data["can_record"])
        token = uuid4().hex
        draft = self.save_term(token)
        self.assertEqual(draft.status_code, 201, draft.data)
        self.assertEqual(self.save_term(token).data, draft.data)
        self.assertEqual(self.save_term(evidence="Overlapping update").status_code, 409)
        first = self.client.get(self.url, self.scope)
        self.assertEqual((first.data["days_overdue"], first.data["balance"]), (1, "150.03"))
        revised = self.save_term(expected_revision=1, due_date=(self.today + timedelta(days=7)).isoformat(),
                                 evidence="Synthetic patient rescheduled payment")
        self.assertEqual(revised.status_code, 201, revised.data)
        latest = self.client.get(self.url, self.scope)
        self.assertEqual(latest.data["days_overdue"], 0)
        self.assertEqual([row["revision"] for row in latest.data["items"]], [2, 1])
        self.assertEqual([row["revision"] for row in self.client.get(self.url, self.scope | {"before": 2}).data["items"]], [1])
        history = self.client.get(self.url, self.scope | {"as_of": self.yesterday.isoformat()})
        self.assertEqual(history.status_code, 200, history.data)
        self.assertFalse(history.data["can_record"])
        self.assertEqual((history.data["current"], history.data["balance"], history.data["items"]), (None, "150.03", []))
        self.assertEqual(AuditLog.objects.filter(business=self.business, metadata__kind="receivable_due_date").count(), 2)
        self.assertEqual(FinancialEvent.objects.count(), 1)
        self.assertFalse(Payment.objects.exists())

    def test_settled_debt_cannot_add_terms_and_driver_keeps_existing_history(self):
        self.assertEqual(self.save_term().status_code, 201)
        record_payment(actor=self.owner, data=self.scope | {"amount": Decimal("150.03"), "client": self.patient_client.pk,
            "currency": "KZT", "appointment": self.appointment.pk, "method": "cash",
            "occurred_at": timezone.now(), "submission_id": uuid4()})
        response = self.client.get(self.url, self.scope)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertFalse(response.data["can_record"])
        self.assertIsNone(response.data["balance"])
        self.assertIsNone(response.data["days_overdue"])
        self.assertEqual(response.data["current"]["revision"], 1)
        self.assertEqual(self.save_term(expected_revision=1).status_code, 409)
        self.assertEqual(ReceivableTermRevision.objects.count(), 1)

    def test_term_cannot_be_written_by_actor_without_network_finance_permissions(self):
        self.assertEqual(self.client.get(f"/api/receivables/{self.event.pk + 100}/terms/", self.scope).status_code, 404)
        self.assertEqual(self.save_term(evidence=" ").status_code, 400)
        self.client.force_authenticate(self.doctor)
        self.assertEqual(self.client.get(self.url, self.scope).status_code, 403)
        self.assertEqual(self.save_term().status_code, 403)
        self.assertFalse(ReceivableTermRevision.objects.exists())

    def test_unmigrated_register_stays_readable_and_exposes_setup_state(self):
        with patch("apps.payments.receivable_terms_views.connection.introspection.table_names", return_value=[]):
            terms = self.client.get(self.url, self.scope)
            self.assertEqual(terms.data, {"state": "setup_required"})
            self.assertEqual(self.save_term().status_code, 409)
            opened = self.client.get("/api/analytics/reports/balances/receivables/", self.scope)
        self.assertEqual(opened.status_code, 200, opened.data)
        self.assertEqual(opened.data["rows"][0]["balance"], "150.03")
