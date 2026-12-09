from decimal import Decimal
from unittest import TestCase

from .payroll_preview import payroll_example


class PayrollExampleTests(TestCase):
    example = {
        "fixed_basis": "gross", "guarantee_mode": "none", "fixed_earned": Decimal("200000.00"),
        "piece_earned": Decimal("500000.00"), "kpi_earned": Decimal("100000.00"),
        "supplements": Decimal("0.00"), "reversals": Decimal("0.00"), "employer_costs": Decimal("96000.00"),
    }

    def test_control_example_keeps_net_unknown_and_does_not_double_count_deductions(self):
        result = payroll_example(**self.example)
        self.assertEqual(result["gross"], Decimal("800000.00"))
        self.assertEqual(result["employer_total"], Decimal("896000.00"))
        self.assertIsNone(result["net"])
        self.assertIsNone(result["remaining"])
        with_deductions = payroll_example(**self.example, deductions=Decimal("80000"), confirmed_paid=Decimal("600000"))
        self.assertEqual(with_deductions["net"], Decimal("720000.00"))
        self.assertEqual(with_deductions["remaining"], Decimal("120000.00"))
        self.assertEqual(with_deductions["employer_total"], result["employer_total"])

    def test_guarantee_semantics_and_reversal_are_explicit(self):
        base = self.example | {"reversals": Decimal("25000"), "supplements": Decimal("5000")}
        extra = payroll_example(**(base | {"guarantee_mode": "add", "guarantee_amount": Decimal("100000")}))
        minimum = payroll_example(**(base | {"guarantee_mode": "top_up", "guarantee_amount": Decimal("850000")}))
        self.assertEqual(extra["gross"], Decimal("880000.00"))
        self.assertEqual(minimum["gross"], Decimal("830000"))
        already_met = payroll_example(**(base | {"guarantee_mode": "top_up", "guarantee_amount": Decimal("300000")}))
        self.assertEqual(already_met["gross"], Decimal("780000.00"))
        unknown = payroll_example(**(base | {"guarantee_mode": "top_up"}))
        self.assertIsNone(unknown["gross"])

    def test_net_contract_and_missing_kpi_never_infer_gross(self):
        net_terms = payroll_example(**(self.example | {"fixed_basis": "net"}), confirmed_paid=Decimal("20000"))
        self.assertIsNone(net_terms["gross"])
        self.assertIsNone(net_terms["employer_total"])
        self.assertEqual(net_terms["confirmed_paid"], Decimal("20000"))
        self.assertIsNone(net_terms["remaining"])
        self.assertIsNone(payroll_example(**(self.example | {"kpi_earned": None}))["gross"])
        self.assertEqual(payroll_example(**(self.example | {"kpi_earned": Decimal("0")}))["gross"], Decimal("700000.00"))
