from decimal import Decimal

from django.test import SimpleTestCase, TestCase, override_settings

from apps.analytics.tests_manual_finance import SelectedFinancialSourceFixtures
from apps.core.models import AuditLog

from .kpi_target_preview import estimate_target
from .models import FinancialEvent, Payment


class KPITargetPreviewMathTests(SimpleTestCase):
    def test_master_control_case(self):
        report = estimate_target(target=Decimal("3000000.00"), actual=Decimal("2520000.00"),
                                 rate=Decimal("30.00"), bonus=Decimal("200000.00"))
        self.assertEqual(Decimal(report["progress"]), Decimal("84.00"))
        self.assertEqual(Decimal(report["remaining"]), Decimal("480000.00"))
        self.assertEqual(Decimal(report["percent_reward"]), Decimal("756000.00"))
        self.assertEqual(Decimal(report["earned_bonus"]), Decimal("0.00"))
        self.assertEqual(Decimal(report["reward_at_target"]), Decimal("1100000.00"))

    def test_zero_goal_does_not_imply_progress_or_goal_bonus(self):
        report = estimate_target(target=Decimal("0.00"), actual=Decimal("19.25"),
                                 rate=Decimal("12.34"), bonus=Decimal("10.00"))
        self.assertIsNone(report["progress"])
        self.assertIsNone(report["remaining"])
        self.assertIsNone(report["reward_at_target"])
        self.assertEqual(Decimal(report["estimated_reward"]), Decimal("2.37545"))
        self.assertEqual(Decimal(report["earned_bonus"]), Decimal(0))

    def test_bonus_is_separate_and_earned_only_at_goal(self):
        report = estimate_target(target=Decimal("100.00"), actual=Decimal("100.00"),
                                 rate=Decimal("25.00"), bonus=Decimal("40.00"))
        self.assertEqual(Decimal(report["progress"]), Decimal("100.00"))
        self.assertEqual(Decimal(report["estimated_reward"]), Decimal("65.00"))
        self.assertEqual(Decimal(report["earned_bonus"]), Decimal("40.00"))


@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class KPITargetPreviewAccessTests(SelectedFinancialSourceFixtures, TestCase):
    def test_only_the_authorized_simulator_user_can_estimate_without_a_payment(self):
        self.business.business_type = "dentistry"
        self.business.save(update_fields=["business_type"])
        url = "/api/analytics/reports/kpi-target-preview/"
        example = {"business": self.business.pk, "target": "3000000", "actual": "2520000", "rate": "30", "bonus": "200000"}
        preview = self.api.post(url, example, format="json")
        self.assertEqual(preview.status_code, 200, preview.data)
        self.assertEqual(preview.headers["Cache-Control"], "private, no-store")
        self.assertEqual(preview.data["progress"], "84.00")
        self.assertEqual(Decimal(preview.data["estimated_reward"]), Decimal("756000.00"))
        for invalid in ({"rate": "100.01"}, {"actual": "-1"}, {"target": "30.001"}, {"bonus": "-1"}):
            self.assertEqual(self.api.post(url, example | invalid, format="json").status_code, 400)
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.api.post(url, example, format="json").status_code, 403)
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())
        self.assertFalse(AuditLog.objects.filter(business=self.business, metadata__kind="kpi_accrual").exists())
