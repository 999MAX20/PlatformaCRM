import csv
from io import StringIO

from django.test import TestCase

from apps.analytics.tests_manual_finance import SelectedFinancialSourceFixtures
from apps.branches.models import Branch, BranchAccess
from apps.businesses.models import BusinessMember
from apps.core.models import AuditLog
from apps.procurement.stock_models import StockMovement

from .models import FinancialEvent, Payment


class SupplierPayablesPreviewTests(SelectedFinancialSourceFixtures, TestCase):
    url = "/api/payments/payables-preview/"

    def preview(self, fields, *, csv_export=False):
        url = self.url + ("csv/" if csv_export else "")
        return self.api.post(url, {"business": self.business.pk, **fields}, format="json")

    def test_part_delivery_and_supplier_prepayment_are_independent(self):
        scenario = {
            "ordered_quantity": "100", "received_quantity": "35", "requested_quantity": "10",
            "contract_amount": "4000000", "accepted_amount": "1400000", "paid_amount": "4000000",
            "applied_amount": "1400000",
        }
        response = self.preview(scenario)
        self.assertEqual(response.status_code, 200, response.data)
        result = response.data
        self.assertEqual(result, {
            "state": "preview", "currency": "KZT", "ordered_quantity": "100.000", "received_quantity": "35.000",
            "pending_quantity": "65.000", "requested_quantity": "10.000", "unrequested_quantity": "55.000",
            "fulfilled_percent": "35.00",
            "contract_amount": "4000000.00", "accepted_amount": "1400000.00", "paid_amount": "4000000.00",
            "applied_amount": "1400000.00", "unapplied_advance": "2600000.00", "payable_amount": "0.00",
        })
        file = self.preview(scenario, csv_export=True)
        self.assertEqual(file.status_code, 200)
        self.assertEqual(list(csv.DictReader(StringIO(file.content.decode("utf-8")))), [result])
        audit = AuditLog.objects.get(business=self.business, metadata__entity_type="supplier_payables_preview")
        self.assertEqual(audit.metadata, {"kind": "export", "entity_type": "supplier_payables_preview", "count": 1})
        self.assertEqual(self.preview(scenario | {"paid_amount": "700000", "applied_amount": "600000"}).data
                         ["payable_amount"], "800000.00")
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())
        self.assertFalse(StockMovement.objects.exists())

    def test_missing_amount_is_distinct_from_confirmed_zero(self):
        scenario = {"ordered_quantity": "5.075", "received_quantity": "1.025", "paid_amount": "123.45"}
        response = self.preview(scenario)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["pending_quantity"], "4.050")
        self.assertEqual(response.data["fulfilled_percent"], "20.19")
        self.assertIsNone(response.data["accepted_amount"])
        self.assertIsNone(response.data["unapplied_advance"])
        self.assertIsNone(response.data["payable_amount"])
        csv_response = self.preview(scenario, csv_export=True)
        self.assertEqual(next(csv.DictReader(StringIO(csv_response.content.decode("utf-8"))))["payable_amount"], "")
        zero = self.preview(scenario | {"accepted_amount": "50", "applied_amount": "0"}).data
        self.assertEqual((zero["unapplied_advance"], zero["payable_amount"]), ("123.45", "50.00"))

    def test_delivery_progress_preserves_missing_and_complete_boundaries(self):
        scenario = {"ordered_quantity": "100", "requested_quantity": "0"}
        for received, expected in ((None, None), ("0", "0.00"), ("99.999", "99.99"), ("100", "100.00")):
            with self.subTest(received=received):
                fields = scenario | {"received_quantity": received}
                preview = self.preview(fields)
                self.assertEqual(preview.status_code, 200)
                self.assertEqual(preview.data["fulfilled_percent"], expected)
                attachment = self.preview(fields, csv_export=True)
                self.assertEqual(attachment.status_code, 200)
                row = next(csv.DictReader(StringIO(attachment.content.decode("utf-8"))))
                self.assertEqual(row["fulfilled_percent"], expected or "")

    def test_validation_and_finance_access_apply_to_both_routes(self):
        scenario = {"ordered_quantity": "100", "received_quantity": "35", "accepted_amount": "10", "paid_amount": "50"}
        for wrong in ({"received_quantity": "101"}, {"requested_quantity": "66"}, {"applied_amount": "10.01"},
                      {"applied_amount": "-1"}, {"paid_amount": "10.001"}, {"unexpected": "1"}):
            with self.subTest(wrong=wrong):
                self.assertEqual(self.preview(scenario | wrong).status_code, 400)
                self.assertEqual(self.preview(scenario | wrong, csv_export=True).status_code, 400)
        self.assertEqual(self.preview(scenario | {"business": self.other_business.pk}).status_code, 403)

        branch = Branch.objects.create(business=self.business, name="Unassigned branch")
        permissions = {resource: {"view": "business"} for resource in ("payments", "clients", "billing")}
        member = BusinessMember.objects.create(business=self.business, user=self.other_owner,
            role=BusinessMember.Roles.ACCOUNTANT, crm_access=permissions)
        access = BranchAccess.objects.create(member=member, all_branches=True)
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.preview(scenario).status_code, 200)
        access.all_branches = False
        access.save(update_fields=["all_branches"])
        self.assertEqual(self.preview(scenario, csv_export=True).status_code, 403, branch.pk)
