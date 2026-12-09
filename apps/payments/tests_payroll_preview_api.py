from django.test import TestCase

from apps.businesses.models import BusinessMember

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

    def calculate_on(self, day, **changes):
        inputs = {"business": self.business.pk, "guarantee_mode": "none", "piece_earned": "0",
                  "kpi_earned": "0", "supplements": "0", "reversals": "0",
                  "terms": {"member": self.employee.pk, "as_of": day}}
        return self.api.post(self.example_url, inputs | changes, format="json")

    def test_january_fixed_terms_keep_the_december_calculation(self):
        self.assertEqual(self.save_terms(effective_on="2026-12-01").status_code, 201)
        before = self.calculate_on("2026-12-31")
        self.assertEqual(before.status_code, 200, before.data)
        self.assertEqual(before.data["gross"], "200000.00")
        self.assertEqual(before.data["fixed_terms"], {"revision": 1, "basis": "gross", "amount": "200000.00",
                                                       "effective_on": "2026-12-01"})
        self.assertEqual(self.save_terms(expected_revision=1, effective_on="2027-01-01", fixed_amount="225000").status_code, 201)
        self.assertEqual(self.save_terms(member=self.namesake.pk, fixed_amount="999000").status_code, 201)
        self.assertEqual(self.calculate_on("2026-12-31").data, before.data)
        january = self.calculate_on("2027-01-01")
        self.assertEqual(january.status_code, 200, january.data)
        self.assertEqual(january.data["fixed_terms"], {"revision": 2, "basis": "gross", "amount": "225000.00",
                                                        "effective_on": "2027-01-01"})
        self.assertEqual(january.data["gross"], "225000.00")
        self.assertIsNone(january.data["net"])
        self.assertEqual(PayrollFixedTermsDraft.objects.count(), 3)
        self.assertFalse(FinancialEvent.objects.exists())
        self.assertFalse(Payment.objects.exists())

    def test_dated_calculation_requires_current_access_and_rejects_salary_overrides(self):
        self.assertEqual(self.save_terms(basis="net").status_code, 201)
        missing = self.calculate_on("2026-12-31")
        self.assertEqual(missing.status_code, 200, missing.data)
        self.assertIsNone(missing.data["fixed_terms"])
        self.assertIsNone(missing.data["gross"])
        net_terms = self.calculate_on("2027-01-01")
        self.assertIsNone(net_terms.data["gross"])
        self.assertEqual(net_terms.data["fixed_terms"]["basis"], "net")
        self.assertEqual(self.calculate_on("2027-01-01", fixed_earned="2").status_code, 400)
        self.assertEqual(self.calculate_on("2027-01-01", fixed_basis="gross").status_code, 400)
        foreign = BusinessMember.objects.get(business=self.other_business, user=self.other_owner)
        self.assertEqual(self.calculate_on("2027-01-01", terms={"member": foreign.pk, "as_of": "2027-01-01"}).status_code, 404)
        self.api.force_authenticate(self.employee.user)
        self.assertEqual(self.calculate_on("2027-01-01").status_code, 403)
