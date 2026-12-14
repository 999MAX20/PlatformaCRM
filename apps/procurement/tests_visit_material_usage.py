from copy import deepcopy
from decimal import Decimal
from unittest import TestCase

from .visit_material_usage import visit_material_usage


def issue(movement, receipt, quantity, *, material=17, unit="piece"):
    return {
        "kind": "consumption", "movement": movement, "source_movement": None,
        "material_id": material, "unit": unit, "receipt": receipt, "quantity": quantity,
    }


def returned(movement, source, receipt, quantity):
    return issue(movement, receipt, quantity) | {"kind": "return", "source_movement": source}


def visit_row(*parts, visit=101, branch=3):
    return {"visit": visit, "branch": branch, "parts": list(parts)}


class VisitMaterialUsageTests(TestCase):
    def test_physical_return_reduces_original_issue_without_assigning_a_norm(self):
        rows = [visit_row(returned(21, 20, 4, "-1.000"), issue(20, 4, "2.000"))]
        rows[0]["prepared"] = [{"material": 17, "quantity": "1.000"}]
        original = deepcopy(rows)
        usage, = visit_material_usage(rows)
        self.assertEqual(usage["actual_quantity"], Decimal("1.000"))
        self.assertIsNone(usage["norm_quantity"])
        self.assertIsNone(usage["deviation_quantity"])
        self.assertEqual(usage["parts"][0]["source_movement"], 20)
        self.assertEqual(usage["parts"][0]["receipt"], 4)
        self.assertEqual(rows, original)

    def test_split_issue_and_repeated_rows_count_each_allocation_once(self):
        first = issue(20, 4, "1") | {"lot": "A", "unit_cost": "7.50", "cost": "7.50"}
        second = issue(20, 5, "1") | {"lot": "A", "unit_cost": None, "cost": None}
        physical_return = returned(21, 20, 5, "-1")
        rows = [visit_row(first, second, physical_return), visit_row(first, second, physical_return)]
        usage, = visit_material_usage(rows)
        self.assertEqual(usage["actual_quantity"], Decimal(1))
        self.assertCountEqual([(p["movement"], p["receipt"]) for p in usage["parts"]],
                              [(20, 4), (20, 5), (21, 5)])
        for part in usage["parts"]:
            self.assertEqual(set(part), {"movement", "receipt", "kind", "source_movement", "quantity"})

    def test_no_stock_usage_from_preparation_or_unrelated_movements(self):
        rows = [
            {"visit": 101, "branch": 3, "kit": {"revision": 1}, "lines": [{"material": 17, "quantity": "2"}]},
            visit_row(*({"kind": kind, "quantity": "2"} for kind in (
                "preparation", "opening", "receipt", "count", "transfer_in", "transfer_out", "refund",
            ))),
            visit_row(issue(20, 4, "2"), visit=None),
        ]
        self.assertEqual(visit_material_usage(rows), [])

    def test_group_keys_and_decimal_quantities_include_untracked_usage(self):
        rows = [
            visit_row(issue(20, 4, "2"), issue(21, 4, "1"), issue(22, 5, "4", material=18)),
            visit_row(issue(23, None, "0.100", unit="ml"), issue(24, None, "0.125", unit="ml")),
            visit_row(issue(25, 6, "5"), branch=7),
            visit_row(issue(26, 4, "6"), visit=102),
        ]
        result = visit_material_usage(rows)
        self.assertEqual(len(result), 5)
        self.assertEqual({
            (r["visit"], r["branch"], r["material_id"], r["unit"]): r["actual_quantity"] for r in result
        }, {
            (101, 3, 17, "piece"): Decimal(3), (101, 3, 18, "piece"): Decimal(4),
            (101, 3, 17, "ml"): Decimal("0.225"), (101, 7, 17, "piece"): Decimal(5),
            (102, 3, 17, "piece"): Decimal(6),
        })

    def test_two_partial_returns_can_confirm_zero_usage_but_not_a_zero_norm(self):
        usage, = visit_material_usage([
            visit_row(returned(22, 20, 4, "-1"), returned(21, 20, 4, "-1"), issue(20, 4, "2")),
        ])
        self.assertEqual(usage["actual_quantity"], Decimal(0))
        self.assertIsNone(usage["norm_quantity"])
        self.assertIsNone(usage["deviation_quantity"])

    def test_missing_or_inconsistent_source_is_not_offset_by_other_stock(self):
        for bad in (
            returned(22, 99, 4, "-1"), returned(22, 20, 5, "-1"), returned(22, 20, 4, "-2"),
            returned(22, None, 4, "-1"), returned(22, 20, 4, "1"), issue(20, 4, "2"), issue(23, None, None),
        ):
            with self.subTest(part=bad):
                usage, = visit_material_usage([visit_row(issue(20, 4, "1"), issue(21, 5, "8"), bad)])
                self.assertIsNone(usage["actual_quantity"])

    def test_combined_returns_cannot_exceed_their_source_even_with_another_issue_from_that_lot(self):
        usage, = visit_material_usage([
            visit_row(issue(20, 4, "1"), issue(21, 4, "2"), returned(22, 20, 4, "-1"), returned(23, 20, 4, "-1")),
        ])
        self.assertIsNone(usage["actual_quantity"])

    def test_return_cannot_borrow_a_source_from_another_visit(self):
        original, other = visit_material_usage([
            visit_row(issue(20, 4, "2")),
            visit_row(returned(21, 20, 4, "-1"), visit=102),
        ])
        self.assertEqual(original["actual_quantity"], Decimal(2))
        self.assertIsNone(other["actual_quantity"])
