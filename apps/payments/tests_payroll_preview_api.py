from django.test import TestCase

from .models import FinancialEvent, Payment
from .payroll_terms_models import PayrollFixedTermsDraft
from .tests_payroll_terms import FixedTermsFixture


class PayrollExampleApiTests(FixedTermsFixture, TestCase):
    example_url = "/api/payroll/example/"

    def calculate(self, **changes):
        inputs = {
            "business": self.business.pk, "fixed_basis": "gross", "guarantee_mode": "none",
            "fixed_earned": "200000", "piece_earned": "500000", "kpi_earned": "100000",
            "supplements": "0", "reversals": "0", "employer_costs": "96000",
        }
        return self.api.post(self.example_url, inputs | changes, format="json")

    def test_control_example_keeps_employee_history_and_money_unchanged(self):
        self.assertEqual(self.save_terms(fixed_amount="2000").status_code, 201)
        example = self.calculate()
        self.assertEqual(example.status_code, 200, example.data)
        self.assertEqual(example["Cache-Control"], "private, no-store")
        self.assertEqual(example.data, {
            "state": "example", "currency": "KZT", "gross": "800000.00", "net": None,
            "employer_total": "896000.00", "confirmed_paid": None, "remaining": None,
        })
        known = self.calculate(guarantee_mode="top_up", guarantee_amount="850000", deductions="70000",
                               reversals="10000", confirmed_paid="700000")
        self.assertEqual(known.status_code, 200, known.data)
        self.assertEqual((known.data["gross"], known.data["net"], known.data["remaining"]),
                         ("840000.00", "770000.00", "70000.00"))
        self.assertEqual(PayrollFixedTermsDraft.objects.count(), 1)
        self.assertFalse(FinancialEvent.objects.exists())
        self.assertFalse(Payment.objects.exists())

    def test_net_terms_no_gross_up_validation_and_permission(self):
        net = self.calculate(fixed_basis="net", deductions="100", confirmed_paid="0")
        self.assertEqual(net.status_code, 200, net.data)
        self.assertIsNone(net.data["gross"])
        self.assertIsNone(net.data["employer_total"])
        self.assertEqual(net.data["confirmed_paid"], "0.00")
        invalid = ({"guarantee_amount": "1"}, {"guarantee_mode": "invalid"}, {"reversals": "-1"})
        for changes in invalid:
            with self.subTest(changes=changes):
                self.assertEqual(self.calculate(**changes).status_code, 400)
        for user in (self.employee.user, self.other_owner):
            self.api.force_authenticate(user)
            denied = self.calculate()
            self.assertEqual(denied.status_code, 403)
            self.assertNotIn("gross", denied.data)
