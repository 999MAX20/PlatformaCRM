import csv
from decimal import Decimal
from io import StringIO
from uuid import uuid4
from zoneinfo import ZoneInfo

from django.test import override_settings
from django.utils import timezone
from rest_framework.test import APITestCase

from apps.payments.models import FinancialEvent, Payment

from . import tests_stock
from .stock_lots import branch_lots
from .stock_models import StockReturnSource


@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class StockReturnCostCoverageTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        tests_stock.InternalStockTests.setUpTestData.__func__(cls)
        cls.business.financial_source_mode = "manual"
        cls.business.save(update_fields=["financial_source_mode"])

    def post_stock(self, path, **fields):
        response = self.client.post(
            f"/api/stock/{path}", {"business": self.business.pk, **fields},
            format="json", HTTP_IDEMPOTENCY_KEY=uuid4().hex,
        )
        self.assertEqual(response.status_code, 201, response.data)
        return response.data

    def test_return_to_priced_lot_keeps_mixed_visit_cost_partial_in_report_and_csv(self):
        self.client.force_authenticate(self.owner)
        material = self.post_stock("", branch=self.branch.pk, name="Gloves", unit="piece")["id"]

        def receive(quantity, revision, **details):
            line = {"material": material, "quantity": quantity, "revision": revision, "receipt_details": details}
            receipt = self.post_stock("movements/", branch=self.branch.pk, kind="receipt", lines=[line])
            return receipt["items"][0]["id"]

        priced = receive("2", 0, lot_code="PRICED", unit_cost="7.50")
        unpriced = receive("1", priced, lot_code="UNPRICED")
        visit_path = f"visit/{self.visit.pk}/"
        zone = ZoneInfo(self.business.timezone)
        start = timezone.localdate(timezone=zone)
        issue = self.post_stock(visit_path, lines=[{"material": material, "quantity": "3", "revision": unpriced}])
        movement = issue["items"][0]["id"]
        self.assertEqual(Decimal(issue["items"][0]["quantity"]), 0)

        options = self.client.get(f"/api/stock/{visit_path}return/", {"business": self.business.pk, "movement": movement})
        self.assertEqual(options.status_code, 200, options.data)
        sources = {item["receipt_id"]: item["id"] for item in options.data["items"]}
        self.assertEqual(set(sources), {priced, unpriced})
        returned = self.post_stock(
            f"{visit_path}return/", source=sources[priced], quantity="1",
            physically_confirmed=True, reason="Unused and inspected",
        )
        self.assertEqual(Decimal(returned["quantity"]), 1)
        self.assertEqual(StockReturnSource.objects.get(movement_id=returned["id"]).source_id, sources[priced])
        lots = branch_lots(self.business, self.branch).filter(movement__material_id=material)
        self.assertEqual(dict(lots.values_list("movement_id", "remaining")), {priced: 1, unpriced: 0})

        url = "/api/analytics/reports/material-costs/"
        scope = {"business": self.business.pk, "branch": self.branch.pk, "visit": self.visit.pk,
                 "start": start.isoformat(), "end": timezone.localdate(timezone=zone).isoformat()}
        report = self.client.get(url, scope)
        self.assertEqual(report.status_code, 200, report.data)
        self.assertEqual(report.data["coverage"], "issued_and_returned_materials")
        self.assertEqual(report.data["incomplete_visits"], 1)
        self.assertEqual(Decimal(report.data["known_cost"]), Decimal("7.50"))
        self.assertEqual(len(report.data["rows"]), 1)
        row = report.data["rows"][0]
        self.assertEqual((row["visit"], row["branch"], row["status"]), (self.visit.pk, self.branch.pk, "partial"))
        self.assertEqual(Decimal(row["known_cost"]), Decimal("7.50"))
        self.assertCountEqual([
            (part["kind"], part["movement"], part["source_movement"], part["receipt"], part["lot"],
             Decimal(part["quantity"]), Decimal(part["unit_cost"]) if part["unit_cost"] is not None else None,
             Decimal(part["cost"]) if part["cost"] is not None else None)
            for part in row["parts"]
        ], [
            ("consumption", movement, None, priced, "PRICED", 2, Decimal("7.50"), Decimal("15.00")),
            ("consumption", movement, None, unpriced, "UNPRICED", 1, None, None),
            ("return", returned["id"], movement, priced, "PRICED", -1, Decimal("7.50"), Decimal("-7.50")),
        ])

        export = self.client.get(url, scope | {"export_revision": report.data["revision"]})
        self.assertEqual(export.status_code, 200)
        lines = list(csv.DictReader(StringIO(export.content.decode("utf-8"))))
        self.assertEqual({(line["visit"], line["branch"], line["status"]) for line in lines},
                         {(str(self.visit.pk), str(self.branch.pk), "partial")})
        fields = ("kind", "movement", "source_movement", "receipt", "lot", "quantity", "unit_cost", "cost")
        self.assertCountEqual(
            [tuple(line[key] for key in fields) for line in lines],
            [tuple("" if part[key] is None else str(part[key]) for key in fields) for part in row["parts"]],
        )
        self.assertEqual(sum(Decimal(line["cost"]) for line in lines if line["cost"]), Decimal("7.50"))
        self.assertFalse(Payment.objects.filter(business=self.business).exists())
        self.assertFalse(FinancialEvent.objects.filter(business=self.business).exists())
