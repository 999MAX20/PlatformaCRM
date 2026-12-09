from django.test import TestCase, override_settings

from apps.payments.models import FinancialEvent, Payment

from .tests_manual_finance import SelectedFinancialSourceFixtures


@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class TaxExampleApiTests(SelectedFinancialSourceFixtures, TestCase):
    url = "/api/analytics/reports/tax-example/"

    def setUp(self):
        super().setUp()
        self.business.business_type = "dentistry"
        self.business.save(update_fields=["business_type"])
        self.scope = {"business": self.business.pk, "price_mode": "included", "price": "110000"}

    def test_control_example_is_read_only_and_does_not_double_count_vat(self):
        response = self.api.post(self.url, self.scope | {
            "vat_rate": "10", "deductible_vat": "3000", "direct_cost": "60000",
            "operating_cost": "15000", "income_tax": "5000",
        }, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        result = response.data
        self.assertEqual((result["state"], result["currency"]), ("example", "KZT"))
        self.assertEqual((result["revenue_without_vat"], result["output_vat"], result["vat_difference"]),
                         ("100000.00", "10000.00", "7000.00"))
        self.assertEqual((result["margin"], result["operating_result"], result["net_result"]),
                         ("40000.00", "25000.00", "20000.00"))
        self.assertFalse(FinancialEvent.objects.exists())
        self.assertFalse(Payment.objects.exists())

    def test_unknown_inputs_validation_and_finance_permission(self):
        unknown = self.api.post(self.url, self.scope, format="json")
        self.assertEqual(unknown.status_code, 200, unknown.data)
        self.assertIsNone(unknown.data["output_vat"])
        self.assertIsNone(unknown.data["net_result"])
        self.assertEqual(unknown.data["price_with_vat"], "110000.00")
        for invalid in ({"vat_rate": "101"}, {"income_tax": "-1"}, {"price_mode": "not_applicable", "vat_rate": "10"}):
            with self.subTest(invalid=invalid):
                self.assertEqual(self.api.post(self.url, self.scope | invalid, format="json").status_code, 400)
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.api.post(self.url, self.scope, format="json").status_code, 403)
