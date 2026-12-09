from decimal import Decimal
from unittest import TestCase

from .tax_preview import tax_example


class TaxExampleTests(TestCase):
    def test_vat_and_profit_example_are_independent(self):
        result = tax_example(price=Decimal("110000"), price_mode="included", vat_rate=Decimal("10"),
                             deductible_vat=Decimal("3000"), direct_cost=Decimal("60000"),
                             operating_cost=Decimal("15000"), income_tax=Decimal("5000"))
        self.assertEqual(result, {
            "revenue_without_vat": Decimal("100000.00"), "output_vat": Decimal("10000.00"),
            "price_with_vat": Decimal("110000"), "vat_difference": Decimal("7000.00"),
            "margin": Decimal("40000.00"), "margin_percent": Decimal("40.00"),
            "operating_result": Decimal("25000.00"), "income_tax": Decimal("5000"),
            "net_result": Decimal("20000.00"),
        })

    def test_tax_exclusive_and_explicitly_inapplicable_modes(self):
        result = tax_example(price=Decimal("100000"), price_mode="excluded", vat_rate=Decimal("10"))
        self.assertEqual((result["revenue_without_vat"], result["output_vat"], result["price_with_vat"]),
                         (Decimal("100000"), Decimal("10000.00"), Decimal("110000.00")))
        self.assertIsNone(result["vat_difference"])
        inapplicable = tax_example(price=Decimal("50"), price_mode="not_applicable",
                                   direct_cost=Decimal("20"), operating_cost=Decimal("0"))
        self.assertEqual((inapplicable["output_vat"], inapplicable["vat_difference"], inapplicable["operating_result"]),
                         (Decimal("0.00"), Decimal("0.00"), Decimal("30")))
        self.assertIsNone(inapplicable["net_result"])

    def test_missing_facts_and_zero_revenue_remain_distinct(self):
        missing = tax_example(price=Decimal("11000"), price_mode="included",
                              operating_cost=Decimal("500"), income_tax=Decimal("100"))
        self.assertEqual(missing["price_with_vat"], Decimal("11000"))
        self.assertIsNone(missing["output_vat"])
        self.assertIsNone(missing["net_result"])
        zero = tax_example(price=Decimal("0"), price_mode="included", vat_rate=Decimal("10"),
                           deductible_vat=Decimal("1"), direct_cost=Decimal("0"),
                           operating_cost=Decimal("0"), income_tax=Decimal("0"))
        self.assertEqual(zero["vat_difference"], Decimal("-1.00"))
        self.assertIsNone(zero["margin_percent"])
        self.assertEqual(zero["net_result"], Decimal("0.00"))
