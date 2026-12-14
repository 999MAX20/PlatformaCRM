from datetime import timedelta
from decimal import Decimal
from unittest.mock import patch
from uuid import uuid4

from django.test import TestCase, override_settings
from django.urls import include, path
from django.utils import timezone
from rest_framework.test import APIClient

from apps.analytics.accrual_register import build_accrual_register
from apps.analytics.finance_overview import financial_overview
from apps.analytics.manual_finance import manual_financial_report
from apps.analytics.profit_loss import accrual_profit_loss
from apps.businesses.models import BusinessCapability
from apps.core.models import AuditLog
from apps.medical.tests_patient_services import key
from apps.procurement.visit_cost_report import add_visit_revenue

from . import tests_visit_calculations
from .balance_register import confirmed_balances
from .cashflow_report import confirmed_cashflow
from .financial_periods import preview_report
from .journal_report import confirmed_journal
from .models import FinancialEvent, Payment, VisitCalculation, VisitPriceCorrection
from .period_models import FinancialPeriod
from .services import record_payment
from .visit_calculations import confirm_visit_calculation, correct_visit_price, read_visit_calculation, visit_debt


urlpatterns = [path("api/client-payments/", include("apps.payments.visit_price_correction_api"))]


@override_settings(DENTAL_MEDICAL_RELEASE_ENABLED=True, DENTAL_FINANCIAL_EVENTS_ENABLED=True,
                   MEDICAL_DATA_KEYS={"test": key(7)}, MEDICAL_DATA_ACTIVE_KEY_ID="test",
                   MEDICAL_IDENTITY_INDEX_KEY=key(8))
class VisitPriceCorrectionTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        tests_visit_calculations.VisitCalculationTests.setUpTestData.__func__(cls)
        cls.business.financial_source_mode = "manual"
        cls.business.save(update_fields=["financial_source_mode"])
        BusinessCapability.objects.update_or_create(business=cls.business, module_key="analytics",
                                                    defaults={"is_enabled": True})

    def finance_scope(self):
        return {"actor": self.owner, "business_id": self.business.pk, "appointment_id": self.appointment.pk}

    def prepare_charge_and_receipt(self, amount):
        confirm_visit_calculation(**self.finance_scope(), source_version=self.source.pk, consent=True, amounts=[
            {"procedure_id": procedure, "amount": Decimal(price)}
            for procedure, price in zip(self.procedures[:2], ("60000", "40000"), strict=True)
        ])
        charge = FinancialEvent.objects.get(calculation__appointment=self.appointment)
        self.day = charge.effective_date
        self.period = FinancialPeriod.objects.create(
            business=self.business, start=self.day, end=self.day + timedelta(days=1),
            business_timezone=self.business.timezone, created_by=self.owner,
        )
        receipt, _ = record_payment(actor=self.owner, data={
            "business": self.business.pk, "client": self.patient_client.pk, "appointment": self.appointment.pk,
            "currency": "KZT", "amount": Decimal(amount), "method": Payment.Methods.CARD,
            "occurred_at": timezone.now(), "submission_id": uuid4(),
        })
        return charge.pk, receipt.pk

    def correct(self, key="e02-confirm"):
        return correct_visit_price(**self.finance_scope(), source_version=self.source.pk, expected_total="100000.00",
                                   new_total="80000.00", reason="Согласованная новая стоимость",
                                   idempotency_key=key)

    def cashflow(self):
        return confirmed_cashflow(self.business, start=self.day, end=self.day, branch=self.appointment.branch_id,
                                  group_by="day", method=None)

    def debts(self):
        return confirmed_balances(self.business, day=self.day, branch=self.appointment.branch_id,
                                  register="receivables", client=self.patient_client.pk)

    def test_partial_payment_updates_charge_projections_without_moving_money(self):
        charge_id, receipt_id = self.prepare_charge_and_receipt("60000")
        original_calc = VisitCalculation.objects.values().get(appointment=self.appointment)
        original_charge = FinancialEvent.objects.values().get(pk=charge_id)
        original_receipt = Payment.objects.values().get(pk=receipt_id)
        cashflow = self.cashflow()
        self.assertEqual(self.debts()["total"], "40000.00")

        result = self.correct()
        replay = self.correct()
        self.assertEqual(result.status_code, 201)
        self.assertTrue(replay.replayed)
        self.assertEqual(replay.data, result.data)
        self.assertEqual(read_visit_calculation(**self.finance_scope()), result.data)
        self.assertEqual(tuple(result.data[field] for field in ("total", "paid", "remaining", "overpaid")),
                         ("80000.00", "60000.00", "20000.00", "0.00"))
        self.assertEqual(visit_debt(self.owner, self.business.pk, self.appointment.pk), "20000.00")
        self.assertEqual(VisitCalculation.objects.values().get(appointment=self.appointment), original_calc)
        self.assertEqual(FinancialEvent.objects.values().get(pk=charge_id), original_charge)
        self.assertEqual(Payment.objects.values().get(), original_receipt)
        self.assertEqual(self.cashflow(), cashflow)

        correction = VisitPriceCorrection.objects.get()
        self.assertEqual((correction.calculation_id, correction.actor_id, correction.reason),
                         (original_calc["id"], self.owner.pk, "Согласованная новая стоимость"))
        fact = FinancialEvent.objects.get(visit_price_correction=correction)
        self.assertIsNone(fact.payment_id)
        self.assertEqual(fact.amount, Decimal("20000.00"))
        self.assertTrue(AuditLog.objects.filter(metadata__kind="visit_price_reduced",
                                               metadata__financial_fact=fact.pk).exists())

        branch = self.appointment.branch_id
        journal = confirmed_journal(self.business, start=self.day, end=self.day, branch=branch, kind="accruals", fact=None)
        self.assertEqual([(row["id"], row["kind"], row["amount"]) for row in journal["rows"]],
                         [(fact.pk, FinancialEvent.Kinds.VISIT_PRICE_REDUCTION, "20000.00"),
                          (charge_id, FinancialEvent.Kinds.CHARGE, "100000.00")])
        self.assertEqual((journal["rows"][0]["source_id"], journal["rows"][0]["visit"]),
                         (correction.pk, self.appointment.pk))
        (debtor,) = self.debts()["rows"]
        self.assertEqual((debtor["principal"], debtor["reversed"], debtor["balance"]),
                         ("100000.00", "20000.00", "20000.00"))
        pnl = accrual_profit_loss(self.business, start=self.day, end=self.day, branch=branch,
                                  show_materials=False, compare=False)["current"]["lines"]
        self.assertEqual([pnl[item]["amount"] for item in ("charges", "reversals", "recognized_net")],
                         ["100000.00", "20000.00", "80000.00"])
        report = manual_financial_report(self.business, user=self.owner, start_date=self.day, end_date=self.day,
                                         result={})
        self.assertEqual(report["accrual_coverage"]["posted_amount"], "80000.00")
        self.assertEqual(Decimal(report["net_receipts"]), Decimal("60000.00"))
        register = build_accrual_register(self.business, self.day, self.day)
        self.assertEqual(register["total"], "80000.00")
        correction_row = next(row for row in register["rows"] if row["id"] == fact.pk)
        self.assertEqual((correction_row["amount"], correction_row["visit_id"], correction_row["reverses_fact_id"]),
                         ("-20000.00", self.appointment.pk, charge_id))
        overview = financial_overview(self.business, start=self.day, end=self.day, branch=branch,
                                      show_material_cost=False)
        self.assertEqual(overview["metrics"]["accruals"]["amount"], "80000.00")
        window = preview_report(self.period)
        self.assertEqual((window["charges"], window["receipts"], window["refunds"], window["count"]),
                         ("80000.00", "60000.00", "0.00", 3))
        costs = [{"visit": self.appointment.pk, "branch": branch, "known_cost": "9000.00"}]
        add_visit_revenue(self.business, costs, start=self.day, end=self.day, branch=branch)
        self.assertEqual((costs[0]["recognized_revenue"], costs[0]["revenue_fact_count"], costs[0]["known_cost"]),
                         ("80000.00", 2, "9000.00"))

    def test_full_payment_creates_unresolved_excess_without_refund_or_advance(self):
        _, receipt_id = self.prepare_charge_and_receipt("100000")
        report = self.correct().data
        self.assertEqual(tuple(report[field] for field in ("total", "paid", "remaining", "overpaid")),
                         ("80000.00", "100000.00", "0.00", "20000.00"))
        self.assertEqual(self.debts()["rows"], [])
        receipt = Payment.objects.get()
        self.assertEqual((receipt.pk, receipt.amount, receipt.refunded_amount, receipt.advance_branch_id),
                         (receipt_id, Decimal("100000.00"), Decimal("0.00"), None))
        self.assertEqual([(row["payment"], row["kind"], row["amount"]) for row in self.cashflow()["rows"]],
                         [(receipt_id, "receipt", "100000.00")])

    def test_audit_failure_rolls_back_correction_and_allows_normal_retry(self):
        self.prepare_charge_and_receipt("60000")
        with patch("apps.payments.visit_calculations.write_actor_audit_log", side_effect=RuntimeError("audit unavailable")):
            with self.assertRaisesMessage(RuntimeError, "audit unavailable"):
                self.correct()
        self.assertFalse(VisitPriceCorrection.objects.exists())
        self.assertFalse(FinancialEvent.objects.filter(kind=FinancialEvent.Kinds.VISIT_PRICE_REDUCTION).exists())
        self.assertEqual(self.debts()["total"], "40000.00")
        self.assertEqual(self.correct().data["remaining"], "20000.00")

    def api_payload(self):
        return {"business": self.business.pk, "appointment": self.appointment.pk, "source_version": self.source.pk,
                "expected_total": "100000.00", "new_total": "80000.00", "reason": "Новая согласованная стоимость"}

    @override_settings(ROOT_URLCONF=__name__)
    def test_api_confirms_and_replays_one_correction_for_partial_payment(self):
        charge_id, receipt_id = self.prepare_charge_and_receipt("60000")
        api = APIClient()
        api.force_authenticate(self.owner)
        url = "/api/client-payments/visit-price-correction/"
        before = self.cashflow()
        response = api.post(url, self.api_payload(), format="json", HTTP_IDEMPOTENCY_KEY="e02-api")
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual((response.data["total"], response.data["paid"], response.data["remaining"]),
                         ("80000.00", "60000.00", "20000.00"))
        self.assertEqual(response.headers["Cache-Control"], "private, no-store")
        repeat = api.post(url, self.api_payload(), format="json", HTTP_IDEMPOTENCY_KEY="e02-api")
        self.assertEqual((repeat.status_code, repeat.data), (200, response.data))
        self.assertEqual(VisitPriceCorrection.objects.count(), 1)
        self.assertEqual(Payment.objects.get().pk, receipt_id)
        self.assertEqual(FinancialEvent.objects.get(pk=charge_id).amount, Decimal("100000.00"))
        self.assertEqual(self.cashflow(), before)

    @override_settings(ROOT_URLCONF=__name__)
    def test_api_requires_financial_permission_and_a_confirmation_key(self):
        self.prepare_charge_and_receipt("100000")
        api = APIClient()
        url = "/api/client-payments/visit-price-correction/"
        api.force_authenticate(self.doctor)
        denied = api.post(url, self.api_payload(), format="json", HTTP_IDEMPOTENCY_KEY="e02-doctor")
        self.assertEqual(denied.status_code, 403, denied.data)
        api.force_authenticate(self.owner)
        invalid = api.post(url, self.api_payload(), format="json")
        self.assertEqual(invalid.status_code, 400, invalid.data)
        self.assertFalse(VisitPriceCorrection.objects.exists())
        self.assertEqual(self.debts()["rows"], [])
        response = api.post(url, self.api_payload(), format="json", HTTP_IDEMPOTENCY_KEY="e02-paid")
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual((response.data["remaining"], response.data["overpaid"]), ("0.00", "20000.00"))
        self.assertEqual(Payment.objects.count(), 1)
