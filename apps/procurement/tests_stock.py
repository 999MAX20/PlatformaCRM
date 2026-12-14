import csv
import io
import json
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from decimal import Decimal
from threading import Barrier
from unittest import skipUnless
from unittest.mock import patch
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError
from django.db import close_old_connections, connection, connections
from django.test import TestCase, TransactionTestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.branches.models import Branch, BranchAccess
from apps.businesses.models import Business, BusinessMember
from apps.clients.models import Client
from apps.core.logging import JsonLogFormatter
from apps.core.models import AuditLog
from apps.integrations.models import BusinessEvent, FINANCE_ACTIVITY_OUTBOX_SOURCE
from apps.medical.models import DentalMedicalRecord, MedicalEncounter, MedicalEncounterRevision, PatientProfile
from apps.payments.financial_events import (
    record_booked_visit_event, record_manual_payment_event, record_plan_charge_event, record_recognized_visit_event,
    reverse_plan_charge_event,
)
from apps.payments.models import BookingPriceBasis, FinancialEvent, Payment, PlanCompletionCorrection, PlanTerms, VisitCalculation
from apps.payments.period_models import FinancialPeriod
from apps.scheduling.models import Appointment, AppointmentBookingPreparation, AppointmentResource, Resource, VisitPlan, VisitPlanStep
from apps.services.models import Service

from . import stock, stock_receipt_expiry
from .models import PurchaseRequest
from .stock_consumption_outbox import EVENT_TYPE, replay_consumption_audit
from .stock_models import (
    StockExternalAuthority, StockLotAllocation, StockMaterial, StockMaterialBranchLimits, StockMaterialGTIN, StockMaterialLabel,
    StockMaterialManufacturer, StockMaterialStorageInstruction,
    StockMovement, StockReceiptDetails,
    StockReceiptSupplier, StockReturnSource,
)


class InternalStockTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        User = get_user_model()
        cls.owner = User.objects.create_user(username="stock-owner", email="stock-owner@example.test")
        cls.foreign = User.objects.create_user(username="stock-other", email="stock-other@example.test")
        cls.doctor = User.objects.create_user(username="stock-doctor", email="stock-doctor@example.test",
                                             full_name="Synthetic Stock Dentist")
        cls.business = Business.objects.create(name="Stock clinic", slug="stock-clinic", owner=cls.owner, business_type="dentistry")
        cls.other_business = Business.objects.create(name="Other clinic", slug="other-clinic", owner=cls.foreign)
        cls.branch = Branch.objects.create(business=cls.business, name="First")
        cls.other_branch = Branch.objects.create(business=cls.business, name="Second")
        member = BusinessMember.objects.create(business=cls.business, user=cls.doctor, role="specialist",
            crm_access={"appointments": {"view": "own", "update": "own"}})
        BranchAccess.objects.create(member=member).branches.add(cls.branch)
        patient = Client.objects.create(business=cls.business, full_name="Stock patient")
        specialist = Resource.objects.create(business=cls.business, name="Doctor", resource_type="staff", linked_user=cls.doctor)
        service = Service.objects.create(business=cls.business, name="Appointment", duration_minutes=30)
        cls.visit = Appointment.objects.create(business=cls.business, branch=cls.branch, client=patient, service=service,
            resource=specialist, start_at=timezone.now() - timedelta(hours=1), end_at=timezone.now(), status="completed")

    def setUp(self):
        self.api = APIClient()
        self.api.force_authenticate(self.owner)
        self.scope = {"business": self.business.pk, "branch": self.branch.pk}

    def post(self, path, payload, key=None, expect=201):
        response = self.api.post(f"/api/stock/{path}", payload, format="json", HTTP_IDEMPOTENCY_KEY=key or uuid4().hex)
        self.assertEqual(response.status_code, expect, response.data)
        return response.data

    def add(self, name="Gloves M", sku="GL-M", initial="10", **kwargs):
        return self.post("", self.scope | {"name": name, "sku": sku, "unit": "piece", "initial": initial}, **kwargs)

    def row(self, material, **scope):
        response = self.api.get("/api/stock/", self.scope | scope)
        self.assertEqual(response.status_code, 200, response.data)
        return next(item for item in response.data["items"] if item["id"] == material)

    def count(self, lines, **options):
        return self.post("movements/", self.scope | {"kind": "count", "reason": "Physical count", "lines": lines}, **options)

    def line(self, material, quantity):
        return {"material": material, "quantity": quantity, "revision": self.row(material)["revision"]}

    def test_exact_receipt_draft_materials_require_update_in_the_selected_branch(self):
        first = self.add(name="First receipt draft", sku="FIRST-DRAFT", initial="3")["id"]
        second = self.add(name="Second receipt draft", sku="SECOND-DRAFT", initial="5")["id"]
        self.add(name="Unselected", sku="OTHER")
        foreign = StockMaterial.objects.create(business=self.other_business, name="Foreign", unit="piece")
        movement_count = StockMovement.objects.count()
        selected = self.scope | {"material_ids": [second, foreign.pk, first]}
        url = "/api/stock/"
        result = self.api.get(url, selected)
        self.assertEqual(result.status_code, 200, result.data)
        self.assertEqual(result["Cache-Control"], "private, no-store")
        self.assertEqual([(row["id"], Decimal(row["quantity"])) for row in result.data["items"]],
                         [(first, Decimal(3)), (second, Decimal(5))])
        self.assertIsNone(result.data["next"])
        other_branch = self.api.get(url, selected | {"branch": self.other_branch.pk})
        self.assertEqual([Decimal(row["quantity"]) for row in other_branch.data["items"]], [Decimal(0), Decimal(0)])
        self.assertEqual(self.api.get(url, selected | {"material_ids": [0]}).status_code, 400)
        self.assertEqual(self.api.get(url, selected | {"material_ids": list(range(1, 52))}).status_code, 400)

        member = BusinessMember.objects.create(business=self.business, user=self.foreign, role="manager",
            crm_access={"clinic_services": {"view": "business", "update": "business"}})
        BranchAccess.objects.create(member=member).branches.add(self.branch)
        self.api.force_authenticate(self.foreign)
        self.assertEqual(self.api.get(url, selected).status_code, 200)
        self.assertEqual(self.api.get(url, selected | {"branch": self.other_branch.pk}).status_code, 404)
        member.crm_access = {"clinic_services": {"view": "business"}}
        member.save(update_fields=["crm_access"])
        self.assertEqual(self.api.get(url, selected).status_code, 403)
        self.assertEqual(self.api.get(url, self.scope).status_code, 200)
        self.api.force_authenticate(self.owner)
        StockExternalAuthority.objects.create(business=self.business)
        self.assertEqual(self.api.get(url, selected).data, {"items": [], "next": None, "state": "erp_authoritative"})
        self.assertEqual(StockMovement.objects.count(), movement_count)
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_catalog_manufacturer_metadata_preserves_stock_identity_supplier_and_current_permissions(self):
        first = self.post("", self.scope | {"name": "Similar", "unit": "piece", "sku": "FIRST", "barcode": "00074"})["id"]
        second = self.post("", self.scope | {"name": "Similar", "unit": "piece", "sku": "SECOND"})["id"]
        self.post("movements/", self.scope | {"kind": "receipt", "lines": [
            self.line(first, "2") | {"receipt_details": {"supplier_name": "Warehouse seller", "lot_code": "LOT-1"}},
        ]})

        def save(material, name, article, version, **kwargs):
            return self.post(f"{material}/manufacturer/", self.scope | {
                "name": name, "article": article, "expected_revision": version,
            }, **kwargs)

        def items(value):
            return self.api.get("/api/stock/", self.scope | {"search": value}).data["items"]

        before = {model: model.objects.count() for model in (StockMovement, StockReceiptDetails, Payment, FinancialEvent)}
        self.assertEqual(self.row(first)["manufacturer_details"], {"name": "", "article": "", "revision": 0})
        saved = save(first, " Maker Alpha ", "000-X", 0, key="manufacturer-save", expect=200)
        self.assertEqual(saved, {"name": "Maker Alpha", "article": "000-X", "revision": 1})
        self.assertEqual(save(first, " Maker Alpha ", "000-X", 0, key="manufacturer-save", expect=200), saved)
        self.assertEqual(save(first, "Maker Alpha", "000-X", 1, expect=200), saved)
        save(second, "Maker Beta", "000-X", 0, expect=200)
        save(first, "Outdated", "000-X", 0, expect=409)
        save(first, "Line\nBreak", "000-X", 1, expect=400)
        self.assertEqual([row["id"] for row in items("000-X")], [first, second])
        self.assertEqual([row["id"] for row in items("Maker Alpha")], [first])
        self.assertEqual(items("Warehouse seller"), [])
        self.assertEqual(StockReceiptSupplier.objects.get().name, "Warehouse seller")
        self.assertEqual((self.row(first)["sku"], self.row(first)["barcode"]), ("FIRST", "00074"))
        self.assertEqual(self.row(first, branch=self.other_branch.pk)["manufacturer_details"], saved)

        member = BusinessMember.objects.get(business=self.business, user=self.doctor)
        member.crm_access = {"clinic_services": {"view": "business", "update": "business"}}
        member.save(update_fields=["crm_access"])
        grant = BranchAccess.objects.get(member=member)
        self.api.force_authenticate(self.doctor)
        self.assertEqual(self.row(first)["manufacturer_details"], saved)
        self.assertFalse(self.api.get("/api/stock/context/", {"business": self.business.pk}).data["can_manage_manufacturer_details"])
        save(first, "Restricted", "000-X", 1, expect=403)
        grant.branches.add(self.other_branch)
        changed = save(first, "Maker Gamma", "000-X", 1, key="change-with-network", expect=200)
        self.assertEqual(changed["revision"], 2)
        grant.branches.remove(self.other_branch)
        save(first, "Maker Gamma", "000-X", 1, key="change-with-network", expect=403)
        self.api.force_authenticate(self.foreign)
        save(first, "Foreign", "000-X", 2, expect=404)

        self.api.force_authenticate(self.owner)
        with patch("apps.procurement.stock.manufacturer_details_available", return_value=False):
            self.assertNotIn("manufacturer_details", self.row(first))
            save(first, "", "", 2, expect=409)
        self.assertEqual(save(first, "", "", 2, expect=200)["revision"], 3)
        self.assertEqual([row["id"] for row in items("000-X")], [second])
        self.assertEqual(StockMaterialManufacturer.objects.count(), 2)
        audit = AuditLog.objects.filter(metadata__kind="stock_material_manufacturer_changed", entity_id=str(first)).order_by("pk")
        self.assertEqual([(event.metadata["before"]["name"], event.metadata["after"]["name"]) for event in audit],
                         [("", "Maker Alpha"), ("Maker Alpha", "Maker Gamma"), ("Maker Gamma", "")])
        self.assertEqual({model: model.objects.count() for model in before}, before)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_catalog_gtin_is_versioned_and_distinct_from_exact_receipt_barcode(self):
        number = "000096385074"
        first = self.post("", self.scope | {"name": "Similar", "sku": "FIRST", "barcode": "00074",
                                           "unit": "piece", "initial": "2"})["id"]
        second = self.add("Similar", "SECOND", initial="0")["id"]
        barcode_match = self.post("", self.scope | {"name": "Packaging", "sku": "THIRD",
                                                   "barcode": number, "unit": "piece"})["id"]

        def save(material, value, revision, **kwargs):
            return self.post(f"{material}/gtin/", self.scope | {
                "number": value, "expected_revision": revision,
            }, **kwargs)

        def ids(**filters):
            result = self.api.get("/api/stock/", self.scope | filters)
            self.assertEqual(result.status_code, 200, result.data)
            return [row["id"] for row in result.data["items"]]

        before = {model: model.objects.count() for model in (StockMovement, StockReceiptDetails, Payment, FinancialEvent)}
        self.assertEqual(self.row(first)["gtin_details"], {"number": "", "revision": 0})
        for invalid in (96385074, "96385075", "00000000", "９６３８５０７４", "00 0096385074", "00096385074"):
            with self.subTest(invalid=invalid):
                save(first, invalid, 0, expect=400)
        self.assertFalse(StockMaterialGTIN.objects.exists())
        saved = save(first, f" {number} ", 0, key="save-gtin", expect=200)
        self.assertEqual(saved, {"number": number, "revision": 1})
        self.assertEqual(save(first, number, 0, key="save-gtin", expect=200), saved)
        self.assertEqual(save(first, number, 1, expect=200), saved)
        save(first, "012345678905", 0, expect=409)
        save(second, "96385074", 0, expect=200)
        self.assertEqual(ids(search="00000096385074"), [first, second])
        self.assertEqual(ids(search="96385075"), [])
        self.assertEqual(ids(search="96385074"), [first, second, barcode_match])
        self.assertEqual(ids(barcode=number), [barcode_match])
        self.assertEqual(ids(barcode="00074"), [first])
        self.assertEqual(self.row(first, branch=self.other_branch.pk)["gtin_details"], saved)
        self.assertEqual(self.row(first)["sku"], "FIRST")

        member = BusinessMember.objects.get(business=self.business, user=self.doctor)
        member.crm_access = {"clinic_services": {"view": "business", "update": "business"}}
        member.save(update_fields=["crm_access"])
        grant = BranchAccess.objects.get(member=member)
        self.api.force_authenticate(self.doctor)
        self.assertEqual(self.row(first)["gtin_details"], saved)
        self.assertFalse(self.api.get("/api/stock/context/", {"business": self.business.pk}).data["can_manage_gtin"])
        self.assertEqual(self.api.get("/api/stock/", self.scope | {"branch": self.other_branch.pk}).status_code, 404)
        save(first, "4006381333931", 1, expect=403)
        grant.branches.add(self.other_branch)
        changed = save(first, "4006381333931", 1, key="gtin-scope", expect=200)
        self.assertEqual(changed["revision"], 2)
        grant.branches.remove(self.other_branch)
        save(first, "4006381333931", 1, key="gtin-scope", expect=403)
        self.api.force_authenticate(self.foreign)
        save(first, "10012345678902", 2, expect=404)
        foreign_branch = Branch.objects.create(business=self.other_business, name="Foreign storage")
        self.assertEqual(self.api.get("/api/stock/", {"business": self.other_business.pk, "branch": foreign_branch.pk,
                                                     "search": "4006381333931"}).data["items"], [])

        self.api.force_authenticate(self.owner)
        with patch("apps.procurement.stock.gtin_details_available", return_value=False):
            self.assertNotIn("gtin_details", self.row(first))
            save(first, "", 2, expect=409)
        self.assertEqual(save(first, "", 2, expect=200), {"number": "", "revision": 3})
        self.assertEqual(ids(search="4006381333931"), [])
        audit = AuditLog.objects.filter(metadata__kind="stock_material_gtin_changed", entity_id=str(first)).order_by("pk")
        self.assertEqual([(event.metadata["before"]["number"], event.metadata["after"]["number"]) for event in audit],
                         [("", number), (number, "4006381333931"), ("4006381333931", "")])
        self.assertEqual({model: model.objects.count() for model in before}, before)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_catalog_storage_instruction_tracks_source_without_changing_stock(self):
        material = self.add(initial="2")["id"]
        instructions = "Use original packaging.\nKeep away from direct light."
        source = "Synthetic maker instructions rev. 4"
        before = self.row(material)
        frozen = {model: model.objects.count() for model in (StockMovement, StockReceiptDetails, Payment, FinancialEvent)}

        def save(text, reference, version, **kwargs):
            return self.post(f"{material}/storage-instruction/", self.scope | {
                "instructions": text, "source": reference, "expected_revision": version,
            }, **kwargs)

        empty = {"instructions": "", "source": "", "revision": 0}
        self.assertEqual(before["storage_instruction"], empty)
        save(instructions, "", 0, expect=400)
        save("", source, 0, expect=400)
        save(instructions, "two\nlines", 0, expect=400)
        self.assertFalse(StockMaterialStorageInstruction.objects.exists())
        saved = save(instructions, source, 0, key="storage-source", expect=200)
        self.assertEqual(saved, {"instructions": instructions, "source": source, "revision": 1})
        self.assertEqual(save(instructions, source, 0, key="storage-source", expect=200), saved)
        self.assertEqual(save(instructions, source, 1, expect=200), saved)
        save(instructions, "Outdated", 0, expect=409)
        self.assertEqual(self.row(material, branch=self.other_branch.pk)["storage_instruction"], saved)
        self.assertNotIn("storage_instruction", self.row(material, purpose="receipt_match"))

        member = BusinessMember.objects.get(business=self.business, user=self.doctor)
        member.crm_access = {"clinic_services": {"view": "business"}}
        member.save(update_fields=["crm_access"])
        self.api.force_authenticate(self.doctor)
        self.assertEqual(self.row(material)["storage_instruction"], saved)
        self.assertFalse(self.api.get("/api/stock/context/", {"business": self.business.pk}).data[
            "can_manage_storage_instruction"])
        save(instructions, "Reader cannot change source", 1, expect=403)
        self.assertEqual(self.api.get("/api/stock/", self.scope | {"branch": self.other_branch.pk}).status_code, 404)
        member.crm_access["clinic_services"]["update"] = "business"
        member.save(update_fields=["crm_access"])
        save(instructions, "Editor of one branch", 1, expect=403)
        self.api.force_authenticate(self.foreign)
        save(instructions, "Foreign", 1, expect=404)

        self.api.force_authenticate(self.owner)
        with patch("apps.procurement.stock.storage_instruction_available", return_value=False):
            self.assertNotIn("storage_instruction", self.row(material))
            save("", "", 1, expect=409)
        self.assertEqual(save("", "", 1, expect=200), empty | {"revision": 2})
        after = self.row(material)
        self.assertEqual({key: value for key, value in before.items() if key != "storage_instruction"},
                         {key: value for key, value in after.items() if key != "storage_instruction"})
        audit = AuditLog.objects.filter(metadata__kind="stock_material_storage_instruction_changed").order_by("pk")
        self.assertEqual([(entry.metadata["before"]["source"], entry.metadata["after"]["source"]) for entry in audit],
                         [("", source), (source, "")])
        self.assertTrue(all(entry.actor_id == self.owner.pk for entry in audit))
        self.assertEqual({model: model.objects.count() for model in frozen}, frozen)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_excess_stock_estimates_an_exact_eligible_lot_without_posting(self):
        material = self.post("", self.scope | {"name": "Excess material", "unit": "gram", "requires_receipt_lot": True})["id"]
        StockMaterialBranchLimits.objects.create(material_id=material, branch=self.branch, maximum=Decimal(5))
        today = timezone.localdate(timezone=ZoneInfo(self.business.timezone))

        def receive(quantity, **details):
            row = self.line(material, quantity) | {"receipt_details": details}
            return self.post("movements/", self.scope | {"kind": "receipt", "lines": [row]})["items"][0]["id"]

        known = receive("5", lot_code="CONFIRMED", unit_cost="12.0050")
        unknown = receive("2", lot_code="UNKNOWN")
        zero = receive("1", lot_code="ZERO", unit_cost="0")
        expired = receive("4", lot_code="EXPIRED", unit_cost="3", expires_on=(today - timedelta(days=1)).isoformat())
        unnumbered = receive("3", unit_cost="4")
        self.assertEqual(Decimal(self.row(material)["quantity"]), 15)
        route = f"/api/stock/{material}/excess-stock/"

        def request(expected=200, **params):
            response = self.api.get(route, self.scope | params)
            self.assertEqual(response.status_code, expected, response.data)
            return response

        models = (StockMovement, StockLotAllocation, StockReceiptDetails, PurchaseRequest, Payment, FinancialEvent, AuditLog)
        before = {model: model.objects.count() for model in models}
        context = request()
        self.assertEqual(context["Cache-Control"], "private, no-store")
        self.assertEqual([Decimal(context.data[key]) for key in ("usable_quantity", "maximum", "excess_quantity")], [8, 5, 3])
        self.assertEqual([item["receipt"] for item in context.data["items"]], [known, unknown, zero])
        self.assertEqual([item["receipt"] for item in request(after=known).data["items"]], [unknown, zero])
        self.assertIsNone(context.data["estimate"])
        calculated = request(receipt=known, quantity="2.125").data["estimate"]
        self.assertEqual(calculated, {"receipt": known, "quantity": "2.125", "usable_after": "5.875",
            "unit_cost": "12.0050", "value": "25.5106250", "currency": "KZT"})
        receipt = self.api.get(f"/api/stock/{material}/history/", self.scope | {"movement": known, "receipt": known}).data
        self.assertEqual(receipt["items"][0]["receipt_details"]["unit_cost"], "12.0050")
        no_price = request(receipt=unknown, quantity="1").data["estimate"]
        self.assertIsNone(no_price["value"])
        self.assertIsNone(no_price["currency"])
        confirmed_zero = request(receipt=zero, quantity="1").data["estimate"]
        self.assertEqual((Decimal(confirmed_zero["value"]), confirmed_zero["currency"]), (0, "KZT"))
        request(expected=400, receipt=known, quantity="3.001")
        request(expected=400, receipt=unknown, quantity="2.001")
        request(expected=400, receipt=known, quantity="0")
        request(expected=400, receipt=known)
        request(expected=400, receipt=expired, quantity="1")
        request(expected=400, receipt=unnumbered, quantity="1")
        second = request(branch=self.other_branch.pk).data
        self.assertIsNone(second["maximum"])
        self.assertIsNone(second["excess_quantity"])
        self.assertEqual(second["items"], [])
        request(expected=400, branch=self.other_branch.pk, receipt=known, quantity="1")

        reader = BusinessMember.objects.get(business=self.business, user=self.doctor)
        reader.crm_access = {"clinic_services": {"view": "business"}, "payments": {"view": "business"},
                             "sensitive_fields": {"view_all": "business"}}
        reader.save(update_fields=["crm_access"])
        self.api.force_authenticate(self.doctor)
        self.assertEqual(request(receipt=known, quantity="2.125").data["estimate"], calculated)
        request(expected=404, branch=self.other_branch.pk)
        reader.crm_access.pop("sensitive_fields")
        reader.save(update_fields=["crm_access"])
        request(expected=403, receipt=known, quantity="2.125")
        self.api.force_authenticate(self.foreign)
        request(expected=404, receipt=known, quantity="2.125")
        self.assertEqual({model: model.objects.count() for model in models}, before)

        self.api.force_authenticate(self.owner)
        self.count([self.line(material, "12") | {"lot_removals": [{"receipt_id": known, "quantity": "3"}]}])
        self.assertEqual(Decimal(request().data["excess_quantity"]), 0)
        request(expected=400, receipt=known, quantity="2.125")
        StockExternalAuthority.objects.create(business=self.business)
        request(expected=409)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_excess_stock_estimates_distinct_lots_with_a_shared_limit_and_known_subtotal(self):
        material = self.post("", self.scope | {"name": "Selected lots", "unit": "gram"})["id"]
        limit = StockMaterialBranchLimits.objects.create(material_id=material, branch=self.branch, maximum=Decimal(7))

        def receive(quantity, lot, **details):
            line = self.line(material, quantity) | {"receipt_details": {"lot_code": lot} | details}
            return self.post("movements/", self.scope | {"kind": "receipt", "lines": [line]})["items"][0]["id"]

        first = receive("5", "FIRST", unit_cost="12.0050")
        second = receive("4", "SECOND", unit_cost="4.1250")
        unknown = receive("3", "UNKNOWN")
        zero = receive("2", "ZERO", unit_cost="0")
        expired = receive("6", "EXPIRED", unit_cost="3",
                          expires_on=(timezone.localdate(timezone=ZoneInfo(self.business.timezone)) - timedelta(days=1)).isoformat())
        route = f"/api/stock/{material}/excess-stock/"

        def request(picks, expected=200, **params):
            lines = [{"receipt": receipt, "quantity": quantity} for receipt, quantity in picks]
            response = self.api.post(route, self.scope | {"lines": lines} | params, format="json")
            self.assertEqual(response.status_code, expected, getattr(response, "data", None))
            return response

        models = (StockMovement, StockLotAllocation, StockReceiptDetails, PurchaseRequest, Payment, FinancialEvent, AuditLog)
        before = {model: model.objects.count() for model in models}
        picks = [(first, "1.125"), (second, "2.250"), (zero, "0.500")]
        full = request(picks, after=first)
        self.assertEqual(full["Cache-Control"], "private, no-store")
        complete = full.data["batch_estimate"]
        self.assertEqual([Decimal(complete[key]) for key in ("quantity", "usable_after", "value", "known_value", "unpriced_quantity")],
                         [Decimal("3.875"), Decimal("10.125"), Decimal("22.786875"), Decimal("22.786875"), Decimal("0")])
        self.assertEqual(complete["currency"], "KZT")
        self.assertEqual([line["receipt"] for line in complete["lines"]], [first, second, zero])
        self.assertEqual(Decimal(complete["lines"][-1]["value"]), 0)
        self.assertNotIn(first, [row["receipt"] for row in full.data["items"]])
        partial = request(picks + [(unknown, "1.250")]).data["batch_estimate"]
        self.assertIsNone(partial["value"])
        self.assertEqual(Decimal(partial["known_value"]), Decimal("22.786875"))
        self.assertEqual(Decimal(partial["unpriced_quantity"]), Decimal("1.250"))
        self.assertIsNone(partial["lines"][-1]["unit_cost"])
        request([(first, "4"), (second, "4")], expected=400)
        request([(first, "5.001"), (second, "1")], expected=400)
        request([(first, "1"), (first, "1")], expected=400)
        request([(first, "1"), (expired, "1")], expected=400)
        request([(first, "1"), (second, "1")], expected=400, branch=self.other_branch.pk)

        reader = BusinessMember.objects.get(business=self.business, user=self.doctor)
        reader.crm_access = {"clinic_services": {"view": "business"}, "payments": {"view": "business"},
                             "sensitive_fields": {"view_all": "business"}}
        reader.save(update_fields=["crm_access"])
        self.api.force_authenticate(self.doctor)
        self.assertEqual(request(picks).data["batch_estimate"], complete)
        request(picks, expected=404, branch=self.other_branch.pk)
        reader.crm_access.pop("sensitive_fields")
        reader.save(update_fields=["crm_access"])
        request(picks, expected=403)
        self.api.force_authenticate(self.foreign)
        request(picks, expected=404)
        self.api.force_authenticate(self.owner)
        limit.maximum = Decimal(14)
        limit.save(update_fields=["maximum"])
        request(picks, expected=400)
        self.assertEqual({model: model.objects.count() for model in models}, before)

    def test_purchase_simulation_uses_current_branch_stock_and_creates_no_records(self):
        material = self.post("", self.scope | {"name": "Compound", "sku": "SIM", "unit": "gram", "initial": "2.5"})["id"]
        whole_material = self.add(initial="0")["id"]
        StockMaterialBranchLimits.objects.create(material_id=material, branch=self.branch, maximum=Decimal("5.75"))
        day = timezone.localdate(timezone=ZoneInfo(self.business.timezone))
        arrival = day + timedelta(days=4)
        params = self.scope | {"quantity": "3.750", "unit_price": "12.0050", "delivery_cost": "1.25",
            "arrival_on": arrival.isoformat(), "payment_on": day.isoformat(),
            "expires_on": (arrival - timedelta(days=1)).isoformat()}
        models = (StockMovement, StockReceiptDetails, AuditLog, Payment, FinancialEvent, PurchaseRequest)
        before = {model: model.objects.count() for model in models}

        def simulate(content=None, target=material):
            return self.api.post(f"/api/stock/{target}/purchase-simulation/", params if content is None else content, format="json")

        first = simulate()
        self.assertEqual(first.status_code, 200, first.data)
        self.assertEqual(first["Cache-Control"], "private, no-store")
        self.assertEqual(first.data, simulate().data)
        self.assertEqual(first.data["currency"], self.business.currency)
        self.assertEqual(first.data["days_to_expiry"], -1)
        self.assertEqual(first.data["arrival_on"], arrival)
        self.assertEqual(first.data["payment_on"], day)
        expected = {"current_quantity": "2.5", "projected_quantity": "6.25", "over_maximum": "0.5", "total": "46.26875"}
        self.assertEqual({key: Decimal(first.data[key]) for key in expected},
                         {key: Decimal(value) for key, value in expected.items()})
        second = simulate({key: value for key, value in params.items() if key != "expires_on"} |
            {"branch": self.other_branch.pk, "unit_price": "0", "delivery_cost": "0"})
        self.assertEqual(second.status_code, 200, second.data)
        self.assertEqual(Decimal(second.data["current_quantity"]), 0)
        self.assertEqual(Decimal(second.data["projected_quantity"]), Decimal("3.75"))
        self.assertEqual(Decimal(second.data["total"]), 0)
        self.assertNotIn("E", second.data["total"])
        self.assertIsNone(second.data["days_to_expiry"])
        self.assertIsNone(second.data["over_maximum"])
        self.assertEqual(simulate(params | {"expires_on": arrival.isoformat()}).data["days_to_expiry"], 0)
        self.assertEqual(simulate(params | {"expires_on": (arrival + timedelta(days=5)).isoformat()}).data["days_to_expiry"], 5)
        self.assertEqual(simulate(target=whole_material).status_code, 400)
        self.assertEqual(simulate(params | {"delivery_cost": "-1"}).status_code, 400)
        self.assertEqual(simulate(params | {"arrival_on": (day - timedelta(days=1)).isoformat()}).status_code, 400)

        reader = BusinessMember.objects.get(business=self.business, user=self.doctor)
        reader.crm_access = {"clinic_services": {"view": "business"}}
        reader.save(update_fields=["crm_access"])
        self.api.force_authenticate(self.doctor)
        self.assertEqual(simulate().status_code, 403)
        self.assertEqual(simulate(params | {"branch": self.other_branch.pk}).status_code, 404)
        self.api.force_authenticate(self.foreign)
        self.assertEqual(simulate().status_code, 404)
        self.api.force_authenticate(self.owner)
        StockExternalAuthority.objects.create(business=self.business)
        self.assertEqual(simulate().status_code, 409)
        self.assertEqual({model: model.objects.count() for model in models}, before)

    def test_receipt_barcode_lookup_is_exact_and_the_receipt_remains_an_explicit_command(self):
        path = "/api/stock/"
        code = "000712"
        payload = {"unit": "piece", "barcode": code}
        first = self.post("", self.scope | payload | {"name": "Same name", "sku": "A"})["id"]
        second = self.post("", self.scope | payload | {"name": "Same name", "sku": "B"})["id"]
        similar = self.post("", self.scope | payload | {"name": code, "sku": code, "barcode": "0007120"})["id"]
        foreign_branch = Branch.objects.create(business=self.other_business, name="Foreign storage")
        foreign_scope = {"business": self.other_business.pk, "branch": foreign_branch.pk}
        self.api.force_authenticate(self.foreign)
        separate = self.post("", foreign_scope | payload | {"name": "Other business", "sku": "A"})["id"]
        self.assertEqual(self.api.get(path, self.scope | {"barcode": code}).status_code, 404)
        self.assertEqual([row["id"] for row in self.api.get(path, foreign_scope | {"barcode": code}).data["items"]], [separate])
        self.api.force_authenticate(self.owner)

        lookup = self.scope | {"barcode": code}
        response = self.api.get(path, lookup)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response["Cache-Control"], "private, no-store")
        self.assertEqual([row["id"] for row in response.data["items"]], [first, second])
        self.assertEqual([row["id"] for row in self.api.get(path, lookup | {"after": first}).data["items"]], [second])
        self.assertEqual(self.api.get(path, self.scope | {"barcode": "712"}).data["items"], [])
        self.assertEqual(self.api.get(path, self.scope | {"barcode": ""}).status_code, 400)
        self.assertIn(similar, [row["id"] for row in self.api.get(path, self.scope | {"search": code}).data["items"]])
        self.assertFalse(StockMovement.objects.exists())

        reader = BusinessMember.objects.get(business=self.business, user=self.doctor)
        reader.crm_access = {"clinic_services": {"view": "business"}}
        reader.save(update_fields=["crm_access"])
        self.api.force_authenticate(self.doctor)
        self.assertEqual(self.api.get(path, self.scope).status_code, 200)
        self.assertEqual(self.api.get(path, lookup).status_code, 403)
        self.assertEqual(self.api.get(path, lookup | {"branch": self.other_branch.pk}).status_code, 404)
        self.api.force_authenticate(self.owner)

        stock_receipt = self.scope | {"kind": "receipt", "lines": [self.line(second, "2")]}
        posted = self.post("movements/", stock_receipt, key="barcode-selected-receipt")
        self.assertEqual(self.post("movements/", stock_receipt, key="barcode-selected-receipt"), posted)
        movement = StockMovement.objects.get()
        self.assertEqual((movement.material_id, movement.branch_id, movement.quantity), (second, self.branch.pk, 2))
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())
        StockExternalAuthority.objects.create(business=self.business)
        self.assertEqual(self.api.get(path, lookup).data["state"], "erp_authoritative")

    def test_internal_label_resolves_only_the_exact_material_with_current_catalog_and_branch_access(self):
        material = self.add(name="Same material", sku="FIRST")["id"]
        other = self.add(name="Same material", sku="SECOND")["id"]
        path = f"{material}/label/"
        url = f"/api/stock/{path}"
        self.assertEqual(self.api.get(url, self.scope).data, {"code": None})
        with patch("apps.procurement.stock.write_actor_audit_log", side_effect=RuntimeError("Audit unavailable")):
            self.post(path, self.scope, expect=500)
        self.assertFalse(StockMaterialLabel.objects.exists())

        issued = self.post(path, self.scope, expect=200)
        self.assertEqual(set(issued), {"code"})
        self.assertEqual(UUID(issued["code"]).version, 4)
        self.assertEqual(self.post(path, self.scope, expect=200), issued)
        self.assertEqual(self.post(path, self.scope | {"branch": self.other_branch.pk}, expect=200), issued)
        scan = self.scope | {"label": issued["code"]}
        same_names = self.api.get("/api/stock/", self.scope | {"search": "Same material"})
        self.assertEqual([item["id"] for item in same_names.data["items"]], [material, other])
        response = self.api.get("/api/stock/", scan)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response["Cache-Control"], "private, no-store")
        row, = response.data["items"]
        self.assertEqual(row["id"], material)
        self.assertEqual(Decimal(row["quantity"]), 10)
        self.assertTrue({"code", "unit_cost", "appointment"}.isdisjoint(row))
        other_branch = self.api.get("/api/stock/", scan | {"branch": self.other_branch.pk})
        self.assertEqual(Decimal(other_branch.data["items"][0]["quantity"]), 0)
        self.assertEqual(self.api.get("/api/stock/", scan | {"label": "bad"}).status_code, 400)

        member = BusinessMember.objects.get(business=self.business, user=self.doctor)
        member.crm_access = {"clinic_services": {"view": "business"}}
        member.save(update_fields=["crm_access"])
        self.api.force_authenticate(self.doctor)
        self.assertEqual(self.api.get(url, self.scope).data, issued)
        self.post(path, self.scope, expect=403)
        self.assertEqual(self.api.get("/api/stock/", scan | {"branch": self.other_branch.pk}).status_code, 404)
        member.crm_access = {"clinic_services": {"view": "none"}}
        member.save(update_fields=["crm_access"])
        self.assertEqual(self.api.get(url, self.scope).status_code, 403)
        self.assertEqual(self.api.get("/api/stock/", scan).status_code, 403)

        other_tenant_branch = Branch.objects.create(business=self.other_business, name="Outside")
        other_scope = {"business": self.other_business.pk, "branch": other_tenant_branch.pk}
        self.api.force_authenticate(self.foreign)
        self.assertEqual(self.api.get(url, other_scope).status_code, 404)
        self.assertEqual(self.api.get("/api/stock/", other_scope | {"label": issued["code"]}).data["items"], [])

        self.api.force_authenticate(self.owner)
        with patch("apps.procurement.stock.material_labels_available", return_value=False):
            self.assertEqual(self.api.get("/api/stock/", self.scope).status_code, 200)
            self.assertEqual(self.api.get(url, self.scope).status_code, 409)
        StockExternalAuthority.objects.create(business=self.business)
        self.assertFalse(self.api.get("/api/stock/context/", {"business": self.business.pk}).data["can_use_material_labels"])
        self.post(path, self.scope, expect=409)
        self.assertEqual(self.api.get("/api/stock/", scan).data["items"], [])
        self.assertEqual(StockMaterialLabel.objects.count(), 1)
        self.assertEqual(AuditLog.objects.filter(metadata__kind="stock_material_label_issued").count(), 1)
        self.assertEqual(StockMovement.objects.count(), 2)
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_material_purchase_price_history_filters_before_paging_and_rechecks_cost_access(self):
        material = self.add(name="Shared name", sku="PRICE", initial="0")["id"]
        duplicate = self.add(name="Shared name", sku="OTHER", initial="0")["id"]
        receipts = []
        for index, price in enumerate(("12.50", "0", None), start=1):
            values = {"lot_code": f"LOT-{index}"}
            if price is not None:
                values["unit_cost"] = price
            line = self.line(material, "2") | {"receipt_details": values}
            receipts.append(self.post("movements/", self.scope | {"kind": "receipt", "lines": [line]})["items"][0]["id"])
        self.post("movements/", self.scope | {"kind": "receipt", "lines": [self.line(duplicate, "1")]})
        stock.post_movements(actor=self.owner, business=self.business, branch=self.other_branch,
            kind=StockMovement.Kinds.RECEIPT, lines=[{"material": material, "quantity": Decimal(1),
                "revision": 0, "receipt_details": {"unit_cost": Decimal("3"), "lot_code": "OTHER-BRANCH"}}])
        transfer = StockMovement.objects.create(material_id=material, branch=self.branch,
            kind=StockMovement.Kinds.TRANSFER_IN, previous=6, quantity=7, lot_tracking=True)
        StockReceiptDetails.objects.create(movement=transfer, unit_cost=Decimal("17.50"), currency="KZT", lot_code="TRANSFER")
        StockMovement.objects.bulk_create([
            StockMovement(material_id=material, branch=self.branch, kind=StockMovement.Kinds.COUNT,
                          previous=7, quantity=7, lot_tracking=True)
            for _ in range(51)
        ])
        path = f"/api/stock/{material}/history/"
        scope = self.scope | {"purchase_prices": "true"}
        before = {model: model.objects.count() for model in (StockMovement, AuditLog, Payment, FinancialEvent)}
        self.assertNotIn(receipts[0], [item["id"] for item in self.api.get(path, self.scope).data["items"]])
        priced = self.api.get(path, scope)
        self.assertEqual(priced.status_code, 200, priced.data)
        self.assertEqual(priced["Cache-Control"], "private, no-store")
        self.assertEqual([item["id"] for item in priced.data["items"]], receipts[::-1])
        values = [item["receipt_details"] for item in priced.data["items"]]
        self.assertEqual((values[0]["unit_cost"], values[0]["currency"]), (None, None))
        self.assertEqual((Decimal(values[1]["unit_cost"]), values[1]["currency"]), (Decimal(0), "KZT"))
        self.assertEqual((Decimal(values[2]["unit_cost"]), values[2]["currency"]), (Decimal("12.50"), "KZT"))
        self.assertEqual([item["id"] for item in self.api.get(path, scope | {"before": receipts[1]}).data["items"]], receipts[:1])
        self.assertEqual(self.api.get(path, scope | {"movement": transfer.pk}).data["items"], [])
        exact = self.api.get(path, self.scope | {"movement": receipts[0]})
        self.assertEqual(exact.data["items"], priced.data["items"][-1:])
        other = self.api.get(path, scope | {"branch": self.other_branch.pk}).data["items"]
        self.assertEqual([row["receipt_details"]["lot_code"] for row in other], ["OTHER-BRANCH"])

        reader = BusinessMember.objects.get(business=self.business, user=self.doctor)
        reader.crm_access = {"clinic_services": {"view": "business"}, "payments": {"view": "business"},
                             "sensitive_fields": {"view_all": "business"}}
        reader.save(update_fields=["crm_access"])
        self.api.force_authenticate(self.doctor)
        context = {"business": self.business.pk}
        self.assertTrue(self.api.get("/api/stock/context/", context).data["can_view_receipt_cost"])
        self.assertEqual(self.api.get(path, scope).status_code, 200)
        self.assertEqual(self.api.get(path, scope | {"branch": self.other_branch.pk}).status_code, 404)
        reader.crm_access.pop("sensitive_fields")
        reader.save(update_fields=["crm_access"])
        self.assertFalse(self.api.get("/api/stock/context/", context).data["can_view_receipt_cost"])
        self.assertEqual(self.api.get(path, scope).status_code, 403)
        self.assertNotIn("unit_cost", self.api.get(path, self.scope | {"movement": receipts[0]}).data["items"][0]["receipt_details"])
        self.api.force_authenticate(self.foreign)
        self.assertEqual(self.api.get(path, scope).status_code, 404)
        self.assertEqual({model: model.objects.count() for model in before}, before)

    def test_opening_count_receipt_history_branch_and_idempotency(self):
        material = self.add(key="same-create")["id"]
        self.assertEqual(self.add(key="same-create")["id"], material)
        self.assertEqual(Decimal(self.row(material, branch=self.other_branch.pk)["quantity"]), 0)
        lines = [self.line(material, "8")]
        self.count(lines, key="same-count")
        self.count(lines, key="same-count")
        stale = self.count(lines, expect=409)
        self.assertEqual(stale["code"], "stock_changed")
        self.post("movements/", self.scope | {"kind": "receipt", "lines": [self.line(material, "5")]})
        self.assertEqual(Decimal(self.row(material, search="gl-m")["quantity"]), 13)
        history = self.api.get(f"/api/stock/{material}/history/", self.scope).data["items"]
        self.assertEqual([row["kind"] for row in history], ["receipt", "count", "opening"])
        self.assertTrue(history[1]["actor"])

    def test_stock_limits_are_optional_versioned_and_scoped_to_one_branch(self):
        material = self.add()["id"]
        path = f"{material}/branch-limits/"
        self.assertNotIn("branch_limits", self.row(material))
        payload = self.scope | {"expected_revision": 0, "minimum": "0", "maximum": "5"}
        self.post(path, payload | {"minimum": "6"}, expect=400)
        self.post(path, payload | {"minimum": "0.5"}, expect=400)
        self.post(path, payload | {"maximum": "-1"}, expect=400)
        with patch("apps.procurement.stock.write_actor_audit_log", side_effect=RuntimeError("Audit unavailable")):
            self.post(path, payload, expect=500)
        self.assertFalse(StockMaterialBranchLimits.objects.exists())

        saved = self.post(path, payload, key="branch-limits", expect=200)
        self.assertEqual(saved, {"minimum": "0.000", "maximum": "5.000", "revision": 1})
        self.assertEqual(self.post(path, payload, key="branch-limits", expect=200), saved)
        self.assertEqual(self.post(path, payload | {"maximum": "6"}, key="branch-limits", expect=409)["code"],
                         "idempotency_conflict")
        self.assertEqual(self.post(path, payload | {"maximum": "6"}, expect=409)["code"], "stock_limits_changed")
        self.assertEqual(self.row(material)["branch_limits"], saved)
        self.assertNotIn("branch_limits", self.row(material, branch=self.other_branch.pk))

        outside_scope = payload | {"branch": self.other_branch.pk, "minimum": None, "maximum": "12"}
        outside = self.post(path, outside_scope, expect=200)
        self.assertEqual(outside, {"minimum": None, "maximum": "12.000", "revision": 1})
        self.assertEqual(self.row(material, branch=self.other_branch.pk)["branch_limits"], outside)
        cleared = self.post(path, payload | {"expected_revision": 1, "minimum": None, "maximum": None}, expect=200)
        self.assertEqual(cleared, {"minimum": None, "maximum": None, "revision": 2})
        self.assertEqual(self.row(material)["branch_limits"], cleared)
        self.assertEqual(self.row(material, branch=self.other_branch.pk)["branch_limits"], outside)

        bulk = self.post("", self.scope | {"name": "Gel", "unit": "gram"})["id"]
        fractional = self.post(f"{bulk}/branch-limits/", payload | {"minimum": "0.125", "maximum": "3.250"}, expect=200)
        self.assertEqual(fractional, {"minimum": "0.125", "maximum": "3.250", "revision": 1})
        self.assertEqual(self.row(bulk)["branch_limits"], fractional)

        member = BusinessMember.objects.get(business=self.business, user=self.doctor)
        member.crm_access = {"clinic_services": {"view": "business", "update": "business"}}
        member.save(update_fields=["crm_access"])
        self.api.force_authenticate(self.doctor)
        self.post(path, outside_scope | {"expected_revision": 1}, expect=404)
        self.assertTrue(self.api.get("/api/stock/context/", {"business": self.business.pk}).data["can_manage_branch_limits"])
        member.crm_access = {"clinic_services": {"view": "business"}}
        member.save(update_fields=["crm_access"])
        self.assertEqual(self.row(material)["branch_limits"], cleared)
        self.post(path, payload, key="branch-limits", expect=403)
        self.api.force_authenticate(self.foreign)
        self.post(path, payload, expect=404)
        self.api.force_authenticate(self.owner)
        with patch("apps.procurement.stock.branch_limits_available", return_value=False):
            self.assertNotIn("branch_limits", self.row(material))
            self.post(path, payload, expect=409)
        StockExternalAuthority.objects.create(business=self.business)
        self.post(path, payload, expect=409)

        changes = AuditLog.objects.filter(metadata__kind="stock_material_branch_limits_changed").order_by("pk")
        self.assertEqual([row.metadata["branch_id"] for row in changes],
                         [self.branch.pk, self.other_branch.pk, self.branch.pk, self.branch.pk])
        self.assertEqual(changes[2].metadata["before"], saved)
        self.assertEqual(changes[2].metadata["after"], cleared)
        self.assertEqual(StockMovement.objects.get(material_id=material).quantity, 10)
        self.assertFalse(PurchaseRequest.objects.exists())
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_packaged_receipt_records_exact_units_and_preserves_confirmed_lot(self):
        material = self.post("", self.scope | {"name": "Tracked box", "unit": "piece", "requires_receipt_lot": True})["id"]
        line = self.line(material, "1") | {"units_per_package": "10", "receipt_details": {"lot_code": "BOX-10", "unit_cost": "2.75"}}
        receipt_payload = self.scope | {"kind": "receipt", "lines": [line]}
        result = self.post("movements/", receipt_payload, key="box-receipt")
        receipt = result["items"][0]
        expected = {"package_count": 1, "units_per_package": "10.000"}
        self.assertEqual(receipt["receipt_packaging"], expected)
        self.assertEqual(self.post("movements/", receipt_payload, key="box-receipt"), result)
        self.post("movements/", receipt_payload | {"lines": [line | {"units_per_package": "11"}]}, key="box-receipt", expect=409)
        self.assertEqual(Decimal(self.row(material)["quantity"]), 10)

        visit_path = f"visit/{self.visit.pk}/"
        visit_line = self.line(material, "2")
        visit_scope = {"business": self.business.pk}
        self.post(visit_path, visit_scope | {"lines": [visit_line]}, expect=400)
        self.post(visit_path, visit_scope | {"lines": [visit_line | {"quantity": "0.5", "confirmed_receipt": receipt["id"]}]}, expect=400)
        self.post(visit_path, visit_scope | {"lines": [visit_line | {"confirmed_receipt": receipt["id"]}]})
        self.assertEqual(Decimal(self.row(material)["quantity"]), 8)
        allocation = StockLotAllocation.objects.get(movement__appointment=self.visit)
        self.assertEqual((allocation.receipt.movement_id, allocation.quantity, allocation.unit_cost),
                         (receipt["id"], Decimal(2), Decimal("2.75")))
        history_url = f"/api/stock/{material}/history/"
        issue, history = self.api.get(history_url, self.scope).data["items"]
        self.assertNotIn("receipt_packaging", issue)
        self.assertEqual(history["receipt_packaging"], expected)
        self.assertEqual(Decimal(history["delta"]), 10)
        audit = AuditLog.objects.get(metadata__kind=stock.RECEIPT_PACKAGING_AUDIT_KIND)
        self.assertEqual((audit.entity_id, audit.actor, audit.metadata["packaging"]), (str(receipt["id"]), self.owner, expected))
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())

        self.api.force_authenticate(self.foreign)
        self.assertEqual(self.api.get(history_url, self.scope).status_code, 404)
        self.post("movements/", receipt_payload, key="foreign-box", expect=404)
        self.assertEqual(StockMovement.objects.filter(material_id=material).count(), 2)

    def test_packaged_receipt_rejects_invalid_units_and_keeps_fractional_stock_exact(self):
        piece = self.post("", self.scope | {"name": "Pieces", "unit": "piece"})["id"]
        gram = self.post("", self.scope | {"name": "Grams", "unit": "gram"})["id"]
        receipt_scope = self.scope | {"kind": "receipt"}
        for material, count, factor in ((piece, "0", "10"), (piece, "0.5", "10"), (piece, "2", "0.5"),
                                        (piece, "1", "0"), (gram, "1", "-1"), (gram, "3", "0.3333"),
                                        (gram, "2", "999999999.999")):
            with self.subTest(material=material, count=count, factor=factor):
                self.post("movements/", receipt_scope | {"lines": [self.line(material, count) | {"units_per_package": factor}]}, expect=400)
        self.count([self.line(gram, "2") | {"units_per_package": "0.333"}], expect=400)
        self.assertFalse(StockMovement.objects.exists())
        self.assertFalse(AuditLog.objects.filter(metadata__kind=stock.RECEIPT_PACKAGING_AUDIT_KIND).exists())

        receipt, = self.post("movements/", receipt_scope | {"lines": [self.line(gram, "3") | {"units_per_package": "0.333"}]})["items"]
        self.assertEqual(Decimal(receipt["delta"]), Decimal("0.999"))
        self.post(f"visit/{self.visit.pk}/", {"business": self.business.pk, "lines": [self.line(gram, "0.125")]})
        self.assertEqual(Decimal(self.row(gram)["quantity"]), Decimal("0.874"))
        history = self.api.get(f"/api/stock/{gram}/history/", self.scope).data["items"]
        self.assertEqual(history[1]["receipt_packaging"], {"package_count": 3, "units_per_package": "0.333"})

    def test_catalog_packaging_changes_and_clears_without_rewriting_receipts(self):
        material = self.post("", self.scope | {"name": "Catalog box", "unit": "piece"})["id"]
        path = f"{material}/purchase-packaging/"
        config = self.scope | {"expected_revision": 0, "units_per_package": "10"}
        self.assertEqual(self.row(material)["purchase_packaging"], {"units_per_package": None, "revision": 0})
        self.post(path, config | {"units_per_package": "0.5"}, expect=400)
        first = self.post(path, config, key="catalog-pack-10", expect=200)
        self.assertEqual(self.post(path, config, key="catalog-pack-10", expect=200), first)
        self.assertEqual(first, {"units_per_package": "10.000", "revision": 1})
        self.assertEqual(self.row(material, branch=self.other_branch.pk)["purchase_packaging"], first)
        self.assertFalse(StockMovement.objects.exists())
        old_line = self.line(material, "1") | {"units_per_package": "10"}
        self.post(path, config | {"units_per_package": "12"}, expect=409)
        updated = self.post(path, config | {"expected_revision": 1, "units_per_package": "12"}, expect=200)
        self.assertEqual(updated, {"units_per_package": "12.000", "revision": 2})

        receipt_scope = self.scope | {"kind": "receipt"}
        self.post("movements/", receipt_scope | {"lines": [old_line]})
        self.post("movements/", receipt_scope | {"lines": [self.line(material, "1") | {"units_per_package": "12"}]})
        cleared = self.post(path, config | {"expected_revision": 2, "units_per_package": None}, expect=200)
        self.assertEqual(cleared, {"units_per_package": None, "revision": 3})
        self.post(path, config | {"units_per_package": "7"}, expect=409)
        self.post(path, config | {"expected_revision": 3, "units_per_package": None}, expect=200)
        history = self.api.get(f"/api/stock/{material}/history/", self.scope).data["items"]
        self.assertEqual([item["receipt_packaging"]["units_per_package"] for item in history], ["12.000", "10.000"])
        self.assertEqual(Decimal(self.row(material)["quantity"]), 22)
        self.assertEqual(AuditLog.objects.filter(metadata__kind="stock_purchase_packaging_changed").count(), 3)
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())

    def test_catalog_packaging_checks_network_scope_on_write_and_replay(self):
        material = self.post("", self.scope | {"name": "Catalog grams", "unit": "gram"})["id"]
        employee = get_user_model().objects.create_user(username="package-manager")
        member = BusinessMember.objects.create(business=self.business, user=employee, role="manager",
            crm_access={"clinic_services": {"view": "business", "update": "business"}})
        access = BranchAccess.objects.create(member=member)
        access.branches.add(self.branch)
        self.api.force_authenticate(employee)
        params = {"business": self.business.pk}
        path = f"{material}/purchase-packaging/"
        payload = self.scope | {"expected_revision": 0, "units_per_package": "0.333"}
        self.assertFalse(self.api.get("/api/stock/context/", params).data["can_manage_purchase_packaging"])
        self.post(path, payload, expect=403)
        access.all_branches = True
        access.save(update_fields=["all_branches"])
        self.assertTrue(self.api.get("/api/stock/context/", params).data["can_manage_purchase_packaging"])
        self.post(path, payload, key="network-packaging", expect=200)
        access.all_branches = False
        access.save(update_fields=["all_branches"])
        self.post(path, payload, key="network-packaging", expect=403)
        self.assertEqual(self.row(material)["purchase_packaging"], {"units_per_package": "0.333", "revision": 1})
        self.api.force_authenticate(self.foreign)
        self.post(path, payload, expect=404)
        self.assertFalse(StockMovement.objects.exists())

    def test_catalog_receipt_remains_available_before_packaging_migration(self):
        material = self.post("", self.scope | {"name": "Existing material", "unit": "piece"})["id"]
        with patch.object(stock, "purchase_packaging_available", return_value=False):
            context = self.api.get("/api/stock/context/", {"business": self.business.pk}).data
            self.assertFalse(context["can_manage_purchase_packaging"])
            self.assertNotIn("purchase_packaging", self.row(material))
            self.post(f"{material}/purchase-packaging/", self.scope | {"expected_revision": 0, "units_per_package": "10"}, expect=409)
            self.post("movements/", self.scope | {"kind": "receipt", "lines": [self.line(material, "1")]})
            self.assertEqual(Decimal(self.row(material)["quantity"]), 1)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_receipt_opening_tightens_eligibility_and_invalidates_same_bucket_csv(self):
        now = timezone.now()
        today = timezone.localdate(now, ZoneInfo(self.business.timezone))
        material = self.post("", self.scope | {"name": "Opened material", "unit": "piece", "requires_receipt_lot": True})["id"]
        original = (today + timedelta(days=5)).isoformat()
        usable = (today + timedelta(days=2)).isoformat()
        receipt, = self.post("movements/", self.scope | {"kind": "receipt", "lines": [self.line(material, "3") | {
            "receipt_details": {"lot_code": "OPEN-1", "expires_on": original, "unit_cost": "7.25"},
        }]})["items"]
        expiry_path = "/api/stock/expiry/"
        report_scope = self.scope | {"window": 7, "state": "expiring"}
        before = self.api.get(expiry_path, report_scope).data
        self.assertIsNone(before["items"][0]["opened_on"])
        path = f"{material}/receipt-opening/"
        opening = self.scope | {"receipt": receipt["id"], "opened_on": today.isoformat(), "usable_through": usable,
                                "source": "Synthetic manufacturer instruction", "whole_receipt_confirmed": True}
        saved = self.post(path, opening, key="opening-1", expect=200)
        self.assertEqual(saved["expires_on"], usable)
        self.assertEqual(self.post(path, opening, key="opening-1", expect=200), saved)
        self.post(path, opening | {"source": "Different document"}, key="opening-1", expect=409)
        self.post(path, opening, expect=409)
        after = self.api.get(expiry_path, report_scope).json()
        opened, = after["items"]
        self.assertEqual((opened["receipt_id"], opened["opened_on"], opened["expires_on"], Decimal(opened["quantity"])),
                         (receipt["id"], today.isoformat(), usable, 3))
        self.assertEqual(before["totals"], after["totals"])
        self.assertNotEqual(before["revision"], after["revision"])
        self.assertEqual(self.api.get(expiry_path, report_scope | {"export_revision": before["revision"]}).status_code, 409)
        export = self.api.get(expiry_path, report_scope | {"export_revision": after["revision"]})
        self.assertEqual(export.status_code, 200)
        exported, = list(csv.DictReader(io.StringIO(export.content.decode())))
        self.assertEqual((exported["receipt_id"], exported["opened_on"], exported["expires_on"], Decimal(exported["quantity"])),
                         (str(receipt["id"]), today.isoformat(), usable, 3))

        history, = self.api.get(f"/api/stock/{material}/history/", self.scope).data["items"]
        self.assertEqual(history["receipt_opening"], saved["receipt_opening"])
        self.assertEqual(history["receipt_opening"]["original_expires_on"], original)
        self.assertNotIn("can_record_receipt_opening", history)
        self.assertEqual(history["receipt_details"]["unit_cost"], "7.2500")
        visit_scope = {"business": self.business.pk}
        visit_path = f"visit/{self.visit.pk}/"
        with patch("django.utils.timezone.now", return_value=now + timedelta(days=3)):
            row = self.row(material)
            self.assertEqual((Decimal(row["quantity"]), Decimal(row["quantity_without_expired_lots"])), (3, 0))
            expired, = self.api.get(expiry_path, self.scope | {"state": "expired", "restricted": True}).data["items"]
            self.assertEqual((expired["opened_on"], expired["restriction"], Decimal(expired["quantity"])),
                             (today.isoformat(), "expired", 3))
            self.assertEqual(self.api.get(f"/api/stock/{visit_path}receipt-lots/", visit_scope | {"material": material}).data["items"], [])
            self.post(visit_path, visit_scope | {"lines": [self.line(material, "1") | {"confirmed_receipt": receipt["id"]}]}, expect=400)
        self.assertEqual(StockMovement.objects.count(), 1)
        self.assertEqual(AuditLog.objects.filter(metadata__kind=stock.RECEIPT_OPENING_AUDIT_KIND).count(), 1)
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_receipt_opening_keeps_earlier_label_and_refuses_unsafe_or_unauthorized_changes(self):
        today = timezone.localdate(timezone=ZoneInfo(self.business.timezone))
        original = (today + timedelta(days=2)).isoformat()
        material = self.post("", self.scope | {"name": "Whole receipt", "unit": "piece"})["id"]

        def receive(lot, date):
            details = {"lot_code": lot}
            if date:
                details["expires_on"] = date
            return self.post("movements/", self.scope | {"kind": "receipt", "lines": [self.line(material, "2") | {
                "receipt_details": details,
            }]})["items"][0]["id"]

        receipt = receive("KNOWN", original)
        unknown = receive("UNKNOWN-DATE", None)
        path = f"{material}/receipt-opening/"
        base = self.scope | {"receipt": receipt, "opened_on": today.isoformat(),
            "usable_through": (today + timedelta(days=7)).isoformat(), "source": "Manufacturer label sample",
            "whole_receipt_confirmed": True}
        for change in ({"whole_receipt_confirmed": False}, {"source": ""},
                       {"opened_on": (today + timedelta(days=1)).isoformat()},
                       {"usable_through": (today - timedelta(days=1)).isoformat()}):
            with self.subTest(change=change):
                self.post(path, base | change, expect=400)
        self.post(path, base | {"receipt": unknown}, expect=409)
        self.post(path, base | {"branch": self.other_branch.pk}, expect=404)
        self.api.force_authenticate(self.doctor)
        self.post(path, base, expect=403)
        self.api.force_authenticate(self.foreign)
        self.post(path, base, expect=404)
        self.api.force_authenticate(self.owner)
        self.assertEqual(self.post(path, base, expect=200)["expires_on"], original)

        used = receive("USED", today.isoformat())
        use_path = f"visit/{self.visit.pk}/"
        self.post(use_path, {"business": self.business.pk, "lines": [self.line(material, "1")]})
        self.assertEqual(StockLotAllocation.objects.get(movement__appointment=self.visit).receipt.movement_id, used)
        self.post(path, base | {"receipt": used}, expect=409)
        self.assertEqual(AuditLog.objects.filter(metadata__kind=stock.RECEIPT_OPENING_AUDIT_KIND).count(), 1)
        self.assertEqual(StockReceiptDetails.objects.get(movement_id=used).expires_on, today)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_receipt_expiry_clarification_updates_availability_without_movement_or_cost(self):
        material = self.add(initial="0")["id"]
        receipt = self.post("movements/", self.scope | {"kind": "receipt",
            "lines": [self.line(material, "3")]})["items"][0]["id"]
        self.assertFalse(StockReceiptDetails.objects.filter(movement_id=receipt).exists())
        before = list(StockMovement.objects.values())
        self.assertEqual(Decimal(self.row(material)["quantity_without_expired_lots"]), 3)
        path = f"{material}/receipt-expiry/"
        expired = timezone.localdate(timezone=ZoneInfo(self.business.timezone)) - timedelta(days=1)
        change = self.scope | {"receipt": receipt, "expires_on": expired.isoformat(), "reason": "Packaging checked"}
        self.post(path, change, key="confirm-expiry", expect=200)
        self.post(path, change, key="confirm-expiry", expect=200)
        self.post(path, change | {"expires_on": "2026-01-15"}, key="confirm-expiry", expect=409)
        self.post(path, change, expect=409)
        current = self.row(material)
        self.assertEqual((Decimal(current["quantity"]), Decimal(current["quantity_without_expired_lots"])), (3, 0))
        self.assertEqual(current["revision"], receipt)
        history = self.api.get(f"/api/stock/{material}/history/", self.scope).data["items"][0]
        self.assertEqual(history["receipt_details"]["expires_on"], expired)
        self.assertTrue(history["expiry_clarified"])
        self.assertNotIn("can_clarify_expiry", history)
        row, = self.api.get("/api/stock/expiry/", self.scope | {"state": "expired"}).data["items"]
        self.assertEqual((row["receipt_id"], row["expires_on"], row["unit_cost"]), (receipt, expired, None))
        self.assertEqual(self.post(f"visit/{self.visit.pk}/", {"business": self.business.pk,
            "lines": [self.line(material, "1")]}, expect=400)["errors"]["lines"], "stock_expired_insufficient")
        self.assertEqual(list(StockMovement.objects.values()), before)
        audit = AuditLog.objects.get(metadata__kind=stock.RECEIPT_EXPIRY_AUDIT_KIND)
        self.assertEqual((audit.actor, audit.entity_id, audit.metadata["previous_expires_on"]),
                         (self.owner, str(receipt), None))
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_expiry_clarification_checks_use_and_permissions_on_each_request(self):
        material = self.add(initial="0")["id"]
        receipt = self.post("movements/", self.scope | {"kind": "receipt",
            "lines": [self.line(material, "3") | {"receipt_details": {"lot_code": "L-001"}}]})["items"][0]["id"]
        path = f"{material}/receipt-expiry/"
        change = self.scope | {"receipt": receipt, "expires_on": "2026-12-08", "reason": "Packaging checked"}
        self.post(path, change | {"branch": self.other_branch.pk}, expect=404)
        self.api.force_authenticate(self.doctor)
        self.post(path, change, expect=403)
        self.api.force_authenticate(self.owner)
        self.post(f"visit/{self.visit.pk}/", {"business": self.business.pk, "lines": [self.line(material, "1")]})
        self.assertEqual(self.post(path, change, expect=409)["code"], "stock_receipt_expiry_review")
        self.assertIsNone(StockReceiptDetails.objects.get(movement_id=receipt).expires_on)
        self.assertFalse(AuditLog.objects.filter(metadata__kind=stock.RECEIPT_EXPIRY_AUDIT_KIND).exists())

        material = self.add(name="Bare receipt", sku="BARE", initial="0")["id"]
        receipt = self.post("movements/", self.scope | {"kind": "receipt",
            "lines": [self.line(material, "3")]})["items"][0]["id"]
        self.post(f"visit/{self.visit.pk}/", {"business": self.business.pk, "lines": [self.line(material, "1")]})
        self.assertEqual(self.post(f"{material}/receipt-expiry/", change | {"receipt": receipt}, expect=409)["code"],
                         "stock_receipt_expiry_review")
        self.assertFalse(StockReceiptDetails.objects.filter(movement_id=receipt).exists())

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_lot_number_clarification_reuses_the_receipt_and_updates_report_and_eligibility(self):
        material = self.post("", self.scope | {"name": "Numbered implant", "unit": "piece",
            "requires_receipt_lot": True})["id"]
        today = timezone.localdate(timezone=ZoneInfo(self.business.timezone))
        details = {"expires_on": today.isoformat(), "unit_cost": "12.50"}
        receipt = self.post("movements/", self.scope | {"kind": "receipt",
            "lines": [self.line(material, "3") | {"receipt_details": details}]})["items"][0]["id"]
        history_url = f"/api/stock/{material}/history/"
        expiry_url = "/api/stock/expiry/"
        before = self.api.get(expiry_url, self.scope).data
        self.assertTrue(self.api.get(history_url, self.scope).data["items"][0]["can_clarify_lot_code"])
        self.assertEqual(Decimal(self.row(material)["numbered_quantity"]), 0)
        path = f"{material}/receipt-lot-code/"
        change = self.scope | {"receipt": receipt, "lot_code": "LOT-042", "reason": "Package label checked"}
        self.post(path, change | {"lot_code": "LOT\nINVALID"}, expect=400)
        self.post(path, change | {"branch": self.other_branch.pk}, expect=404)
        self.api.force_authenticate(self.doctor)
        self.post(path, change, expect=403)
        self.api.force_authenticate(self.owner)
        movements = list(StockMovement.objects.values())
        result = self.post(path, change, key="confirm-lot", expect=200)
        self.assertEqual(result, {"receipt_id": receipt, "lot_code": "LOT-042"})
        self.assertEqual(self.post(path, change, key="confirm-lot", expect=200), result)
        self.post(path, change | {"lot_code": "OTHER"}, key="confirm-lot", expect=409)
        self.assertEqual(self.post(path, change, expect=409)["code"], "stock_receipt_lot_code_review")
        self.assertEqual(result["receipt_id"], self.row(material)["revision"])
        row = self.row(material)
        self.assertEqual((Decimal(row["quantity"]), Decimal(row["numbered_quantity"])), (3, 3))
        history = self.api.get(history_url, self.scope).data["items"][0]
        self.assertTrue(history["lot_code_clarified"])
        self.assertNotIn("can_clarify_lot_code", history)
        self.assertEqual((history["receipt_details"]["lot_code"], history["receipt_details"]["expires_on"],
                          Decimal(history["receipt_details"]["unit_cost"])), ("LOT-042", today, Decimal("12.50")))
        self.assertEqual(self.api.get(expiry_url, self.scope | {"export_revision": before["revision"]}).status_code, 409)
        after = self.api.get(expiry_url, self.scope).data
        csv_result = self.api.get(expiry_url, self.scope | {"export_revision": after["revision"]})
        self.assertEqual(csv_result.status_code, 200)
        exported, = csv.DictReader(io.StringIO(csv_result.content.decode("utf-8")))
        self.assertEqual((exported["lot_code"], Decimal(exported["quantity"])), ("LOT-042", 3))
        audit = AuditLog.objects.get(metadata__kind=stock.RECEIPT_LOT_CODE_AUDIT_KIND)
        self.assertEqual((audit.actor, audit.entity_id, audit.metadata["previous_lot_code"], audit.metadata["reason"]),
                         (self.owner, str(receipt), None, "Package label checked"))
        self.assertEqual(list(StockMovement.objects.values()), movements)
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_lot_number_clarification_recovers_bare_receipt_but_rejects_prior_usage(self):
        for issued in (False, True):
            with self.subTest(issued=issued):
                material = self.add(name=f"Bare receipt {issued}", sku=f"BARE-{issued}", initial="0")["id"]
                receipt = self.post("movements/", self.scope | {"kind": "receipt",
                    "lines": [self.line(material, "3")]})["items"][0]["id"]
                self.assertFalse(StockReceiptDetails.objects.filter(movement_id=receipt).exists())
                if issued:
                    self.post(f"visit/{self.visit.pk}/", {"business": self.business.pk,
                        "lines": [self.line(material, "1")]})
                change = self.scope | {"receipt": receipt, "lot_code": "LATE", "reason": "Checked original label"}
                result = self.post(f"{material}/receipt-lot-code/", change, expect=409 if issued else 200)
                if issued:
                    self.assertEqual(result["code"], "stock_receipt_lot_code_review")
                    self.assertFalse(StockReceiptDetails.objects.filter(movement_id=receipt).exists())
                else:
                    self.assertEqual(StockReceiptDetails.objects.get(movement_id=receipt).lot_code, "LATE")

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_lot_number_clarification_respects_expiry_and_linked_consumption(self):
        expired = timezone.localdate(timezone=ZoneInfo(self.business.timezone)) - timedelta(days=1)
        material = self.post("", self.scope | {"name": "Expired implant", "unit": "piece",
            "requires_receipt_lot": True})["id"]
        receipt = self.post("movements/", self.scope | {"kind": "receipt",
            "lines": [self.line(material, "3") | {"receipt_details": {"expires_on": expired.isoformat()}}]})["items"][0]["id"]
        change = {"lot_code": "MARKING", "reason": "Package checked"}
        self.post(f"{material}/receipt-lot-code/", self.scope | change | {"receipt": receipt}, expect=200)
        self.assertEqual(Decimal(self.row(material)["numbered_quantity"]), 0)
        material = self.add(name="Already issued", sku="USED-LOT", initial="0")["id"]
        receipt = self.post("movements/", self.scope | {"kind": "receipt",
            "lines": [self.line(material, "3") | {"receipt_details": {"unit_cost": "12.50"}}]})["items"][0]["id"]
        issue = self.post(f"visit/{self.visit.pk}/", {"business": self.business.pk, "lines": [self.line(material, "1")]})
        allocation = StockLotAllocation.objects.get(movement_id=issue["items"][0]["id"])
        self.assertEqual(allocation.receipt.movement_id, receipt)
        self.assertEqual(self.post(f"{material}/receipt-lot-code/", self.scope | change | {"receipt": receipt}, expect=409)
                         ["code"], "stock_receipt_lot_code_review")
        self.assertIsNone(StockReceiptDetails.objects.get(movement_id=receipt).lot_code)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_confirmed_supplier_after_receipt_keeps_stock_and_cost_and_updates_export(self):
        material = self.add(initial="0")["id"]
        receipt = self.post("movements/", self.scope | {"kind": "receipt", "lines": [
            self.line(material, "3") | {"receipt_details": {"lot_code": "PART-SUPPLIER", "unit_cost": "12.50"}},
        ]})["items"][0]["id"]
        self.post(f"visit/{self.visit.pk}/", {"business": self.business.pk, "lines": [self.line(material, "1")]})
        snapshots = (list(StockMovement.objects.values()), list(StockLotAllocation.objects.values()))
        path = f"{material}/receipt-supplier/"
        history = f"/api/stock/{material}/history/"
        self.assertTrue(next(row for row in self.api.get(history, self.scope).data["items"]
                             if row["id"] == receipt)["can_clarify_supplier"])
        missing = self.scope | {"supplier": "missing"}
        expiry_url = "/api/stock/expiry/"
        before = self.api.get(expiry_url, missing).data
        self.assertEqual([row["receipt_id"] for row in before["items"]], [receipt])
        change = self.scope | {"receipt": receipt, "supplier_name": "Verified supplier", "reason": "Invoice SI-01"}
        self.post(path, change | {"supplier_name": "Bad\nName"}, expect=400)
        self.post(path, change | {"branch": self.other_branch.pk}, expect=404)
        with patch("apps.procurement.stock.receipt_suppliers_available", return_value=False):
            self.post(path, change, expect=400)
        member = BusinessMember.objects.get(business=self.business, user=self.doctor)
        member.crm_access = {"clinic_services": {"view": "business", "update": "business"}}
        member.save(update_fields=["crm_access"])
        self.api.force_authenticate(self.doctor)
        result = self.post(path, change, key="supplier-source", expect=200)
        self.assertEqual(result, {"receipt_id": receipt, "supplier_name": "Verified supplier"})
        self.assertEqual(self.post(path, change, key="supplier-source", expect=200), result)
        self.post(path, change | {"supplier_name": "Other supplier"}, key="supplier-source", expect=409)
        self.assertEqual(self.post(path, change, expect=409)["code"], "stock_receipt_supplier_review")
        scoped = next(row for row in self.api.get(history, self.scope).data["items"] if row["id"] == receipt)
        self.assertNotIn("unit_cost", scoped["receipt_details"])
        self.assertTrue(scoped["supplier_clarified"])
        self.assertNotIn("can_clarify_supplier", scoped)
        member.crm_access = {"clinic_services": {"view": "business"}}
        member.save(update_fields=["crm_access"])
        self.post(path, change, key="supplier-source", expect=403)
        self.api.force_authenticate(self.foreign)
        self.post(path, change, expect=404)
        self.api.force_authenticate(self.owner)
        self.assertEqual(self.api.get(expiry_url, missing | {"export_revision": before["revision"]}).status_code, 409)
        self.assertEqual(self.api.get(expiry_url, missing).data["items"], [])
        current = self.api.get(expiry_url, self.scope).data
        self.assertEqual(current["quality"]["fields"]["supplier"], {"known": 1, "applicable": 1})
        csv_response = self.api.get(expiry_url, self.scope | {"export_revision": current["revision"]})
        exported, = csv.DictReader(io.StringIO(csv_response.content.decode("utf-8")))
        self.assertEqual((exported["supplier_name"], exported["supplier_status"], Decimal(exported["quantity"]),
                          Decimal(exported["unit_cost"])), ("Verified supplier", "known", 2, Decimal("12.50")))
        audit = AuditLog.objects.get(metadata__kind=stock.RECEIPT_SUPPLIER_AUDIT_KIND)
        self.assertEqual((audit.actor, audit.entity_id, audit.metadata["previous_supplier_name"], audit.metadata["reason"]),
                         (self.doctor, str(receipt), None, "Invoice SI-01"))
        self.assertEqual((list(StockMovement.objects.values()), list(StockLotAllocation.objects.values())), snapshots)
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_supplier_can_be_confirmed_without_creating_lot_details(self):
        material = self.add(initial="0")["id"]
        receipt = self.post("movements/", self.scope | {"kind": "receipt", "lines": [self.line(material, "3")]})["items"][0]["id"]
        self.post(f"{material}/receipt-supplier/", self.scope | {
            "receipt": receipt, "supplier_name": "Verified supplier", "reason": "Invoice SI-02",
        }, expect=200)
        self.assertEqual(StockReceiptSupplier.objects.get(movement_id=receipt).name, "Verified supplier")
        self.assertFalse(StockReceiptDetails.objects.filter(movement_id=receipt).exists())
        self.assertEqual(self.api.get("/api/stock/expiry/", self.scope).data["items"], [])

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_supplier_batch_preview_binds_exact_receipts_and_respects_current_permissions(self):
        first, second, third = [self.add(name=f"Batch material {index}", sku=f"BATCH-{index}", initial="0")["id"]
                                for index in range(3)]
        receipt_ids = [
            self.post("movements/", self.scope | {"kind": "receipt",
                "lines": [self.line(material, "3") | {"receipt_details": {"lot_code": f"LOT-{material}"}}]})["items"][0]["id"]
            for material in (first, second, third)
        ]
        first_receipt, second_receipt, third_receipt = receipt_ids
        preview_path = "receipt-suppliers-preview/"
        confirm_path = "receipt-suppliers-confirm/"
        payload = self.scope | {"receipts": [first_receipt, second_receipt],
                                "supplier_name": "Confirmed Supplier", "reason": "Delivery slip 17"}
        for values in ([first_receipt], [first_receipt, first_receipt]):
            self.post(preview_path, payload | {"receipts": values}, expect=400)
        self.post(preview_path, payload | {"branch": self.other_branch.pk}, expect=404)
        self.api.force_authenticate(self.foreign)
        self.post(preview_path, payload, expect=404)
        self.api.force_authenticate(self.owner)
        initial = self.post(preview_path, payload, expect=200)
        self.assertEqual([item["receipt"] for item in initial["items"]], [first_receipt, second_receipt])
        self.assertNotIn("unit_cost", initial["items"][0])
        self.assertFalse(StockReceiptSupplier.objects.exists())
        self.assertFalse(AuditLog.objects.filter(metadata__kind=stock.RECEIPT_SUPPLIER_AUDIT_KIND).exists())
        submitted = payload | {"confirmation": initial["confirmation"]}
        self.post(confirm_path, submitted | {"reason": "Different basis"}, expect=409)
        self.post(confirm_path, submitted | {"receipts": [first_receipt, third_receipt]}, expect=409)
        self.post(confirm_path, submitted | {"confirmation": "tampered"}, expect=409)
        self.post(f"{first}/receipt-supplier/", self.scope | {
            "receipt": first_receipt, "supplier_name": "Existing Supplier", "reason": "Earlier source",
        }, expect=200)
        self.post(confirm_path, submitted, expect=409)
        self.assertEqual(list(StockReceiptSupplier.objects.values_list("movement_id", flat=True)), [first_receipt])
        mixed = self.post(preview_path, payload, expect=200)
        self.assertIsNone(mixed["confirmation"])
        self.assertEqual(mixed["items"][0]["supplier_name"], "Existing Supplier")

        member = BusinessMember.objects.get(business=self.business, user=self.doctor)
        member.crm_access = {"clinic_services": {"view": "business", "update": "business"}}
        member.save(update_fields=["crm_access"])
        self.api.force_authenticate(self.doctor)
        replacement = payload | {"receipts": [second_receipt, third_receipt]}
        approval = self.post(preview_path, replacement, expect=200)
        member.crm_access = {"clinic_services": {"view": "business"}}
        member.save(update_fields=["crm_access"])
        self.post(confirm_path, replacement | {"confirmation": approval["confirmation"]}, expect=403)
        self.api.force_authenticate(self.owner)
        self.post(confirm_path, replacement | {"confirmation": approval["confirmation"]}, expect=409)
        approval = self.post(preview_path, replacement, expect=200)
        confirm = replacement | {"confirmation": approval["confirmation"]}
        prior = list(StockMovement.objects.values())
        write_audit = stock_receipt_expiry.write_actor_audit_log
        self.api.raise_request_exception = False

        def fail_second_audit(*args, **kwargs):
            if kwargs["instance"].pk == third_receipt:
                raise RuntimeError("Audit unavailable")
            return write_audit(*args, **kwargs)

        with patch("apps.procurement.stock_receipt_expiry.write_actor_audit_log", side_effect=fail_second_audit):
            self.post(confirm_path, confirm, key="supplier-batch", expect=500)
        self.assertEqual(list(StockReceiptSupplier.objects.values_list("movement_id", flat=True)), [first_receipt])
        self.assertEqual(AuditLog.objects.filter(metadata__kind=stock.RECEIPT_SUPPLIER_AUDIT_KIND).count(), 1)
        command = self.post(confirm_path, confirm, key="supplier-batch", expect=200)
        self.assertEqual(command, {"receipts": [second_receipt, third_receipt], "supplier_name": "Confirmed Supplier"})
        self.assertEqual(self.post(confirm_path, confirm, key="supplier-batch", expect=200), command)
        self.post(confirm_path, confirm, expect=409)
        self.assertEqual(list(StockMovement.objects.values()), prior)
        self.assertEqual(AuditLog.objects.filter(metadata__kind=stock.RECEIPT_SUPPLIER_AUDIT_KIND).count(), 3)
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())
        report = self.api.get("/api/stock/expiry/", self.scope).data
        self.assertEqual(report["quality"]["fields"]["supplier"], {"known": 3, "applicable": 3})
        self.assertEqual(self.api.get("/api/stock/expiry/", self.scope | {"supplier": "missing"}).data["items"], [])
        exported = self.api.get("/api/stock/expiry/", self.scope | {"export_revision": report["revision"]})
        rows = csv.DictReader(io.StringIO(exported.content.decode("utf-8")))
        self.assertEqual([(int(row["receipt_id"]), row["supplier_name"]) for row in rows],
                         [(first_receipt, "Existing Supplier"), (second_receipt, "Confirmed Supplier"),
                          (third_receipt, "Confirmed Supplier")])

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_expiry_batch_previews_linked_or_unattributed_use_and_applies_only_fresh_receipts(self):
        code = "BATCH-EXPIRY"
        materials = [self.add(name=f"{code}-{index}", sku=f"{code}-{index}", initial="0")["id"] for index in range(5)]
        first, second, used, changed, ambiguous = materials
        receipt_ids = [
            self.post("movements/", self.scope | {"kind": "receipt", "lines": [
                self.line(material, "3") | {"receipt_details": {"lot_code": f"LOT-{material}", "unit_cost": "7"}},
            ]})["items"][0]["id"]
            for material in materials
        ]
        first_receipt, second_receipt, used_receipt, changed_receipt, ambiguous_receipt = receipt_ids
        self.post(f"visit/{self.visit.pk}/", {"business": self.business.pk, "lines": [self.line(used, "1")]})
        previous = self.row(ambiguous)["revision"]
        StockMovement.objects.create(material_id=ambiguous, branch=self.branch, actor=self.owner,
            kind=StockMovement.Kinds.COUNT, previous=3, quantity=2, lot_tracking=False)
        self.assertEqual(previous, ambiguous_receipt)
        day = timezone.localdate(timezone=ZoneInfo(self.business.timezone))
        date = day - timedelta(days=1)
        payload = self.scope | {"receipts": [first_receipt, second_receipt],
                                "expires_on": date.isoformat(), "reason": "Original labels checked"}
        preview_path = "receipt-expiries-preview/"
        confirm_path = "receipt-expiries-confirm/"
        for receipt in (used_receipt, ambiguous_receipt):
            invalid = self.post(preview_path, payload | {"receipts": [first_receipt, receipt]}, expect=200)
            self.assertIsNone(invalid["confirmation"])
            self.assertTrue(next(row for row in invalid["items"] if row["receipt"] == receipt)["used"])

        before = self.api.get("/api/stock/expiry/", self.scope | {"state": "unknown"}).data
        mixed = payload | {"receipts": [first_receipt, changed_receipt]}
        first_preview = self.post(preview_path, mixed, expect=200)
        self.post(f"{changed}/receipt-expiry/", self.scope | {"receipt": changed_receipt, "expires_on": day.isoformat(),
                                                              "reason": "Earlier validated expiry"}, expect=200)
        self.post(confirm_path, mixed | {"confirmation": first_preview["confirmation"]}, expect=409)
        self.assertIsNone(StockReceiptDetails.objects.get(movement_id=first_receipt).expires_on)
        self.post(preview_path, payload | {"branch": self.other_branch.pk}, expect=404)
        changes = self.post(preview_path, payload, expect=200)
        self.assertEqual([(row["receipt"], row["expires_on"], row["used"]) for row in changes["items"]],
                         [(first_receipt, None, False), (second_receipt, None, False)])
        prior = list(StockMovement.objects.values())
        confirmed = payload | {"confirmation": changes["confirmation"]}
        self.api.force_authenticate(self.foreign)
        self.post(confirm_path, confirmed, expect=404)
        self.api.force_authenticate(self.owner)
        incoming = self.post(confirm_path, confirmed, key="expiry-batch", expect=200)
        self.assertEqual(incoming, {"receipts": [first_receipt, second_receipt], "expires_on": date.isoformat()})
        self.assertEqual(self.post(confirm_path, confirmed, key="expiry-batch", expect=200), incoming)
        self.post(confirm_path, confirmed, expect=409)
        for material in (first, second):
            item = self.row(material)
            self.assertEqual((Decimal(item["quantity"]), Decimal(item["quantity_without_expired_lots"])), (3, 0))
        self.assertEqual(list(StockMovement.objects.values()), prior)
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())
        self.assertEqual(AuditLog.objects.filter(metadata__kind=stock.RECEIPT_EXPIRY_AUDIT_KIND).count(), 3)
        report_scope = self.scope | {"state": "expired"}
        current = self.api.get("/api/stock/expiry/", report_scope).data
        self.assertEqual([row["receipt_id"] for row in current["items"]], [first_receipt, second_receipt])
        exported = self.api.get("/api/stock/expiry/", report_scope | {"export_revision": current["revision"]})
        rows = csv.DictReader(io.StringIO(exported.content.decode("utf-8")))
        self.assertEqual([(int(row["receipt_id"]), row["expires_on"], Decimal(row["unit_cost"])) for row in rows],
                         [(first_receipt, date.isoformat(), 7), (second_receipt, date.isoformat(), 7)])
        self.assertEqual(self.api.get("/api/stock/expiry/", self.scope | {
            "state": "unknown", "export_revision": before["revision"],
        }).status_code, 409)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_lot_code_batch_confirms_each_receipt_value_without_rewriting_movements_or_dates(self):
        materials = [self.post("", self.scope | {"name": name, "unit": "piece", "requires_receipt_lot": True})["id"]
                     for name in ("Fresh implant", "Expired implant", "Separate implant")]
        fresh, expired, separate = materials
        day = timezone.localdate(timezone=ZoneInfo(self.business.timezone))
        past = day - timedelta(days=1)
        original_details = [
            {"expires_on": value.isoformat(), "unit_cost": price}
            for value, price in ((day, "10"), (past, "20"), (day, "30"))
        ]
        fresh_receipt, expired_receipt, separate_receipt = [
            self.post("movements/", self.scope | {"kind": "receipt",
                "lines": [self.line(material, "3") | {"receipt_details": details}]})["items"][0]["id"]
            for material, details in zip(materials, original_details, strict=True)
        ]
        previous = self.add(name="Issued without lot number", sku="ALREADY-USED", initial="0")["id"]
        used_receipt = self.post("movements/", self.scope | {"kind": "receipt",
            "lines": [self.line(previous, "3") | {"receipt_details": {"unit_cost": "1"}}]})["items"][0]["id"]
        self.post(f"visit/{self.visit.pk}/", {"business": self.business.pk, "lines": [self.line(previous, "1")]})

        preview_path = "receipt-lot-codes-preview/"
        confirm_path = "receipt-lot-codes-confirm/"
        lines = [{"receipt": fresh_receipt, "lot_code": "FRESH-100"}, {"receipt": expired_receipt, "lot_code": "PAST-200"}]
        payload = self.scope | {"lot_codes": lines, "reason": "Checked markings"}
        report_url = "/api/stock/expiry/"
        lot_filter = self.scope | {"lot_missing": "true"}
        before = self.api.get(report_url, lot_filter).data
        self.assertEqual([row["receipt_id"] for row in before["items"]],
                         [fresh_receipt, expired_receipt, separate_receipt, used_receipt])
        self.assertEqual(self.api.get(report_url, self.scope | {"export_revision": before["revision"]}).status_code, 409)
        self.post(preview_path, payload | {"lot_codes": [lines[0], lines[0]]}, expect=400)
        self.post(preview_path, payload | {"branch": self.other_branch.pk}, expect=404)
        used_scope = payload | {"lot_codes": [lines[0], {"receipt": used_receipt, "lot_code": "USED"}]}
        used = self.post(preview_path, used_scope, expect=200)
        self.assertIsNone(used["confirmation"])
        self.assertTrue(used["items"][1]["used"])

        overlap = payload | {"lot_codes": [lines[0], {"receipt": separate_receipt, "lot_code": "SEPARATE"}]}
        earlier = self.post(preview_path, overlap, expect=200)
        self.post(f"{separate}/receipt-lot-code/", self.scope | {
            "receipt": separate_receipt, "lot_code": "SEPARATE-SINGLE", "reason": "Individual confirmation",
        }, expect=200)
        self.post(confirm_path, overlap | {"confirmation": earlier["confirmation"]}, expect=409)
        self.assertIsNone(StockReceiptDetails.objects.get(movement_id=fresh_receipt).lot_code)

        planned = self.post(preview_path, payload, expect=200)
        self.assertEqual(planned["lot_codes"], lines)
        self.assertNotIn("unit_cost", planned["items"][0])
        confirmation = payload | {"confirmation": planned["confirmation"]}
        self.post(confirm_path, confirmation | {"lot_codes": [
            {"receipt": fresh_receipt, "lot_code": "PAST-200"}, {"receipt": expired_receipt, "lot_code": "FRESH-100"},
        ]}, expect=409)
        self.api.force_authenticate(self.doctor)
        self.post(confirm_path, confirmation, expect=403)
        self.api.force_authenticate(self.owner)
        prior = list(StockMovement.objects.values())
        confirmed = self.post(confirm_path, confirmation, key="lot-code-batch", expect=200)
        self.assertEqual(confirmed, {"receipts": [fresh_receipt, expired_receipt], "lot_codes": lines})
        self.assertEqual(self.post(confirm_path, confirmation, key="lot-code-batch", expect=200), confirmed)
        self.post(confirm_path, confirmation, expect=409)
        self.assertEqual(Decimal(self.row(fresh)["numbered_quantity"]), 3)
        self.assertEqual(Decimal(self.row(expired)["numbered_quantity"]), 0)
        self.assertEqual(list(StockMovement.objects.values()), prior)
        self.assertEqual([row["receipt_id"] for row in self.api.get(report_url, lot_filter).data["items"]], [used_receipt])
        current = self.api.get(report_url, self.scope).data
        exported = self.api.get(report_url, self.scope | {"export_revision": current["revision"]})
        rows = list(csv.DictReader(io.StringIO(exported.content.decode("utf-8"))))[:2]
        self.assertEqual([(row["lot_code"], row["expires_on"], Decimal(row["unit_cost"])) for row in rows],
                         [("FRESH-100", day.isoformat(), 10), ("PAST-200", past.isoformat(), 20)])
        self.assertEqual(AuditLog.objects.filter(metadata__kind=stock.RECEIPT_LOT_CODE_AUDIT_KIND).count(), 3)
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_external_authority_blocks_new_local_movements_but_keeps_visit_history(self):
        material = self.add(initial="0")["id"]
        line = self.line(material, "3") | {"receipt_details": {"lot_code": "BEFORE-ERP"}}
        receipt = self.post("movements/", self.scope | {"kind": "receipt", "lines": [line]})["items"][0]["id"]
        path = f"visit/{self.visit.pk}/"
        visit = {"business": self.business.pk}
        consumed = self.post(path, visit | {"lines": [self.line(material, "1")]})["items"][0]["id"]
        line = self.line(material, "1")
        allocation = StockLotAllocation.objects.get(movement_id=consumed)
        StockExternalAuthority.objects.create(business=self.business)

        for result in (
            self.post("", self.scope | {"name": "No local parallel stock", "unit": "piece", "initial": "3"}, expect=409),
            self.post("movements/", self.scope | {"kind": "receipt", "lines": [line]}, expect=409),
            self.count([line], expect=409),
            self.post(path, visit | {"lines": [line]}, expect=409),
            self.post(path + "return/", visit | {"source": allocation.pk, "quantity": "1", "reason": "Physical return",
                "physically_confirmed": True}, expect=409),
        ):
            self.assertEqual(result["code"], "stock_erp_read_only")
        history = self.api.get(f"/api/stock/{path}", visit).data
        self.assertFalse(history["can_consume"])
        self.assertFalse(history["can_return"])
        self.assertEqual([row["lot_allocations"][0]["receipt_id"] for row in history["items"]], [receipt])
        self.assertEqual(self.api.get(f"/api/stock/{path}catalog/", visit).data["items"], [])
        self.assertEqual(self.api.get("/api/stock/expiry/", self.scope).status_code, 409)
        self.assertEqual(StockMovement.objects.count(), 3)
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())

    def test_material_creation_can_post_one_first_receipt_without_opening_balance(self):
        fields = self.scope | {"name": "First receipt", "unit": "piece", "first_receipt_quantity": "3"}
        result = self.post("", fields, key="first-receipt")
        self.assertEqual(self.post("", fields, key="first-receipt"), result)
        self.assertEqual(self.post("", fields | {"first_receipt_quantity": "4"}, key="first-receipt", expect=409)
                         ["code"], "idempotency_conflict")
        receipt = StockMovement.objects.get(material_id=result["id"])
        self.assertEqual((receipt.pk, receipt.kind, receipt.previous, receipt.quantity),
                         (result["receipt_id"], StockMovement.Kinds.RECEIPT, 0, 3))
        self.assertEqual(Decimal(self.row(result["id"])["quantity"]), 3)
        against_scope = self.row(result["id"], branch=self.other_branch.pk)
        self.assertEqual(Decimal(against_scope["quantity"]), 0)
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_required_lot_allows_physical_receipt_but_requires_explicit_usable_visit_lot(self):
        created = self.post("", self.scope | {"name": "Tracked implant", "unit": "piece",
            "requires_receipt_lot": True, "first_receipt_quantity": "2"})
        material, unnumbered = created["id"], created["receipt_id"]
        path = f"visit/{self.visit.pk}/"
        scope = {"business": self.business.pk}
        query = scope | {"material": material}
        row = self.row(material)
        self.assertTrue(row["requires_receipt_lot"])
        self.assertEqual((Decimal(row["quantity"]), Decimal(row["numbered_quantity"])), (2, 0))
        self.assertEqual(self.api.get(f"/api/stock/{path}catalog/", scope).data["items"], [])
        self.assertEqual(self.api.get(f"/api/stock/{path}receipt-lots/", query).data["items"], [])

        def receive(lot, *, branch=None, expires=None):
            location = self.scope | ({"branch": branch.pk} if branch else {})
            line = {"material": material, "quantity": "1", "revision": self.row(material, **location)["revision"],
                    "receipt_details": {"lot_code": lot}}
            if expires:
                line["receipt_details"]["expires_on"] = expires.isoformat()
            return self.post("movements/", location | {"kind": "receipt", "lines": [line]})["items"][0]["id"]

        today = timezone.localdate(timezone=ZoneInfo(self.business.timezone))
        expired = receive("EXPIRED", expires=today - timedelta(days=1))
        outside = receive("WRONG-BRANCH", branch=self.other_branch)
        numbered = receive("CONFIRMED", expires=today + timedelta(days=1))
        amount = self.line(material, "1")

        self.api.force_authenticate(self.doctor)
        options = self.api.get(f"/api/stock/{path}receipt-lots/", query)
        self.assertEqual(options.status_code, 200)
        self.assertEqual([(lot["receipt_id"], lot["lot_code"]) for lot in options.data["items"]],
                         [(numbered, "CONFIRMED")])
        self.assertNotIn("unit_cost", options.data["items"][0])
        for receipt in (None, unnumbered, expired, outside):
            line = amount if receipt is None else amount | {"confirmed_receipt": receipt}
            self.post(path, scope | {"lines": [line]}, expect=400)
        self.assertFalse(StockMovement.objects.filter(appointment=self.visit).exists())

        payload = scope | {"lines": [amount | {"confirmed_receipt": numbered}]}
        issued = self.post(path, payload, key="tracked-implant")
        self.assertEqual(self.post(path, payload, key="tracked-implant"), issued)
        movement = StockMovement.objects.get(appointment=self.visit)
        self.assertEqual(movement.lot_allocations.get().receipt.movement_id, numbered)
        self.assertEqual(self.api.get(f"/api/stock/{path}catalog/", scope).data["items"], [])
        self.assertFalse(Payment.objects.filter(appointment=self.visit).exists())
        self.assertFalse(FinancialEvent.objects.filter(business=self.business).exists())
        self.api.force_authenticate(self.foreign)
        self.assertEqual(self.api.get(f"/api/stock/{path}receipt-lots/", query).status_code, 404)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_visit_lot_fefo_pages_keep_ties_and_allow_explicit_selection(self):
        material = self.post("", self.scope | {"name": "FEFO implant", "unit": "piece",
            "requires_receipt_lot": True})["id"]
        today = timezone.localdate(timezone=ZoneInfo(self.business.timezone))

        def receive(code, offset=None, **location):
            scope = self.scope | location
            details = {"lot_code": code, "unit_cost": "12.50"}
            if offset is not None:
                details["expires_on"] = (today + timedelta(days=offset)).isoformat()
            line = {"material": material, "quantity": "1", "revision": self.row(material, **scope)["revision"],
                    "receipt_details": details}
            return self.post("movements/", scope | {"kind": "receipt", "lines": [line]})["items"][0]["id"]

        undated = receive("UNDATED")
        last_dated = receive("LAST", 10)
        receive("EXPIRED", -1)
        wrong_branch = receive("WRONG-BRANCH", 0, branch=self.other_branch.pk)
        tied = [receive(f"TIE-{i}", 2) for i in range(50)]
        first = receive("FIRST", 1)
        path = f"visit/{self.visit.pk}/"
        scope = {"business": self.business.pk}
        query = scope | {"material": material}
        url = f"/api/stock/{path}receipt-lots/"
        expected = [first, *tied, last_dated, undated]
        line = self.line(material, "1")

        self.api.force_authenticate(self.doctor)
        response = self.api.get(url, query)
        self.assertEqual(response.status_code, 200)
        self.assertEqual([item["receipt_id"] for item in response.data["items"]], expected[:50])
        cursor = response.data["next"]
        self.assertEqual(cursor, response.data["items"][-1]["id"])
        self.assertEqual(set(response.data["items"][0]), {"id", "receipt_id", "lot_code", "expires_on", "quantity"})
        wrong_cursor = StockReceiptDetails.objects.get(movement_id=wrong_branch).pk
        self.assertEqual(self.api.get(url, query | {"after": wrong_cursor}).status_code, 404)
        self.post(path, scope | {"lines": [line]}, expect=400)
        self.assertFalse(StockMovement.objects.filter(appointment=self.visit).exists())

        # The doctor confirms a different physical pack and spends the page anchor.
        payload = scope | {"lines": [line | {"confirmed_receipt": expected[49]}]}
        issued = self.post(path, payload, key="fefo-explicit")
        self.assertEqual(self.post(path, payload, key="fefo-explicit"), issued)
        self.assertEqual(StockLotAllocation.objects.get(movement__appointment=self.visit).receipt.movement_id,
                         expected[49])
        response = self.api.get(url, query | {"after": cursor})
        self.assertEqual(response.status_code, 200)
        self.assertEqual([item["receipt_id"] for item in response.data["items"]], expected[50:])
        self.assertIsNone(response.data["next"])
        response = self.api.get(url, query | {"after": response.data["items"][-1]["id"]})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data, {"items": [], "next": None})
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())

    def test_first_receipt_validation_and_failure_leave_no_new_material(self):
        fields = self.scope | {"name": "Rejected first receipt", "unit": "piece", "first_receipt_quantity": "2"}
        self.post("", fields | {"first_receipt_quantity": "0"}, expect=400)
        self.post("", fields | {"first_receipt_quantity": "0.5"}, expect=400)
        self.post("", fields | {"initial": "1"}, expect=400)
        with patch("apps.procurement.stock.write_actor_audit_log", side_effect=RuntimeError("Audit unavailable")):
            self.post("", fields, key="failed-first-receipt", expect=500)
        self.api.force_authenticate(self.doctor)
        self.post("", fields, expect=403)
        self.assertFalse(StockMovement.objects.exists())
        self.assertFalse(self.business.stockmaterial_set.exists())
        self.api.force_authenticate(self.owner)
        self.assertIn("receipt_id", self.post("", fields, key="failed-first-receipt"))

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_material_history_filters_exact_receipt_and_uses_its_share_of_a_mixed_movement(self):
        material = self.add(initial="0")["id"]
        receipts = []
        for quantity, cost in (("2", "12.50"), ("4", "9.25")):
            line = self.line(material, quantity) | {"receipt_details": {"lot_code": "SAME", "unit_cost": cost}}
            receipts.append(self.post("movements/", self.scope | {"kind": "receipt", "lines": [line]})["items"][0]["id"])
        first, second = receipts
        used = self.post(f"visit/{self.visit.pk}/", {"business": self.business.pk, "lines": [self.line(material, "3")]})
        consumption = used["items"][0]["id"]
        url = f"/api/stock/{material}/history/"
        movement_count = StockMovement.objects.count()

        full = self.api.get(url, self.scope).data["items"]
        self.assertEqual([row["lot_receipt_id"] for row in full if "lot_receipt_id" in row], [second, first])
        self.assertEqual([part["receipt_id"] for part in full[0]["lot_allocations"]], receipts)
        for receipt, delta, price in ((first, "-2", "12.50"), (second, "-1", "9.25")):
            response = self.api.get(url, self.scope | {"receipt": receipt})
            self.assertEqual(response.status_code, 200, response.data)
            issued, received = response.data["items"]
            self.assertEqual((issued["id"], received["id"], Decimal(issued["lot_delta"])), (consumption, receipt, Decimal(delta)))
            self.assertEqual([part["receipt_id"] for part in issued["lot_allocations"]], [receipt])
            self.assertEqual(Decimal(received["receipt_details"]["unit_cost"]), Decimal(price))
            page = self.api.get(url, self.scope | {"receipt": receipt, "before": consumption}).data["items"]
            self.assertEqual([row["id"] for row in page], [receipt])
            exact_issue = self.api.get(url, self.scope | {"receipt": receipt, "movement": consumption})
            self.assertEqual(exact_issue.status_code, 200, exact_issue.data)
            self.assertEqual(exact_issue.data, {"items": [issued], "next": None})
            exact_receipt = self.api.get(url, self.scope | {"receipt": receipt, "movement": receipt})
            self.assertEqual(exact_receipt.status_code, 200, exact_receipt.data)
            self.assertEqual(exact_receipt.data, {"items": [received], "next": None})

        exact_scope = self.scope | {"receipt": first, "movement": first}
        self.assertEqual(self.api.get(url, exact_scope | {"movement": second}).data,
                         {"items": [], "next": None})
        self.assertEqual(self.api.get(url, exact_scope | {"branch": self.other_branch.pk}).status_code, 404)
        self.assertEqual(self.api.get(url, exact_scope | {"movement": 0}).status_code, 400)
        self.assertEqual(self.api.get(url, self.scope | {"receipt": consumption}).status_code, 404)
        self.assertEqual(self.api.get(url, self.scope | {"receipt": first, "branch": self.other_branch.pk}).status_code, 404)
        reader = get_user_model().objects.create_user(username="lot-history-reader", email="lot-history-reader@example.test")
        member = BusinessMember.objects.create(business=self.business, user=reader, role="specialist",
            crm_access={"clinic_services": {"view": "business"}})
        BranchAccess.objects.create(member=member).branches.add(self.branch)
        self.api.force_authenticate(reader)
        visible = self.api.get(url, self.scope | {"receipt": first})
        self.assertEqual(visible.status_code, 200, visible.data)
        self.assertNotIn("unit_cost", visible.data["items"][1]["receipt_details"])
        self.assertEqual(self.api.get(url, exact_scope).data, {"items": visible.data["items"][1:], "next": None})
        self.assertEqual(self.api.get(url, exact_scope | {"branch": self.other_branch.pk}).status_code, 404)
        self.api.force_authenticate(self.doctor)
        self.assertEqual(self.api.get(url, exact_scope).status_code, 403)
        self.api.force_authenticate(self.foreign)
        self.assertEqual(self.api.get(url, exact_scope).status_code, 404)
        self.assertEqual(StockMovement.objects.count(), movement_count)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_restricted_expiry_filter_uses_current_consumption_rules_for_list_and_csv(self):
        tracked = self.post("", self.scope | {"name": "Implant", "unit": "piece",
            "requires_receipt_lot": True, "first_receipt_quantity": "1"})
        ordinary = self.post("", self.scope | {"name": "Gauze", "unit": "piece"})
        today = timezone.localdate(timezone=ZoneInfo(self.business.timezone))

        def receive(material, quantity, details):
            line = self.line(material, quantity) | {"receipt_details": details}
            return self.post("movements/", self.scope | {"kind": "receipt", "lines": [line]})["items"][0]["id"]

        unnumbered = receive(tracked["id"], "2", {"expires_on": (today + timedelta(days=12)).isoformat()})
        optional = receive(ordinary["id"], "3", {"unit_cost": "0"})
        expired = receive(ordinary["id"], "4", {"lot_code": "EXPIRED",
            "expires_on": (today - timedelta(days=1)).isoformat(), "unit_cost": "2.50", "supplier_name": "Supplier"})
        usable = receive(tracked["id"], "4", {"lot_code": "TODAY", "expires_on": today.isoformat()})
        movement_count = StockMovement.objects.count()
        url = "/api/stock/expiry/"
        scope = self.scope | {"restricted": "true", "window": 7}
        report = self.api.get(url, scope)
        self.assertEqual(report.status_code, 200, report.data)
        self.assertEqual([(row["receipt_id"], row["restriction"], Decimal(row["quantity"]))
                          for row in report.data["items"]],
                         [(unnumbered, "required_lot_missing", 2), (expired, "expired", 4)])
        self.assertEqual(report.data["quality"]["fields"]["lot_code"], {"known": 1, "applicable": 2})
        self.assertEqual(self.api.get(url, scope | {"state": "later", "supplier": "missing", "price": "missing"})
                         .data["items"], report.data["items"][:1])
        self.assertEqual(self.api.get(url, scope | {"state": "expiring"}).data["items"], [])
        self.assertEqual(self.api.get(url, scope | {"branch": self.other_branch.pk}).data["items"], [])
        with patch("apps.procurement.stock.lot_requirements_available", return_value=False):
            self.assertEqual([row["receipt_id"] for row in self.api.get(url, scope).data["items"]], [expired])
        unfiltered = self.api.get(url, self.scope).data
        self.assertEqual({row["receipt_id"] for row in unfiltered["items"]},
                         {expired, usable, unnumbered, optional})
        self.assertNotIn("restriction", unfiltered["items"][0])
        export_scope = scope | {"export_revision": report.data["revision"]}
        exported = self.api.get(url, export_scope)
        self.assertEqual(exported.status_code, 200)
        rows = csv.DictReader(io.StringIO(exported.content.decode("utf-8")))
        self.assertEqual([(int(row["receipt_id"]), row["restriction"], Decimal(row["quantity"])) for row in rows],
                         [(unnumbered, "required_lot_missing", 2), (expired, "expired", 4)])
        self.assertEqual(self.api.get(url, export_scope | {"restricted": "false"}).status_code, 409)
        self.assertEqual(self.api.get(url, scope | {"restricted": "invalid"}).status_code, 400)
        reader = get_user_model().objects.create_user(username="restricted-lot-reader", email="lot-reader@example.test")
        member = BusinessMember.objects.create(business=self.business, user=reader, role="specialist",
            crm_access={"clinic_services": {"view": "business"}})
        BranchAccess.objects.create(member=member).branches.add(self.branch)
        self.api.force_authenticate(reader)
        readable = self.api.get(url, scope)
        self.assertEqual(readable.status_code, 200, readable.data)
        self.assertEqual([row["receipt_id"] for row in readable.data["items"]], [unnumbered, expired])
        self.assertNotIn("unit_cost", readable.data["items"][0])
        reader_export = scope | {"export_revision": readable.data["revision"]}
        csv_response = self.api.get(url, reader_export)
        self.assertEqual(csv_response.status_code, 200)
        self.assertNotIn("unit_cost", csv.DictReader(io.StringIO(csv_response.content.decode("utf-8"))).fieldnames)
        self.assertEqual(self.api.get(url, scope | {"branch": self.other_branch.pk}).status_code, 404)
        self.assertEqual(self.api.get(url, scope | {"business": self.other_business.pk}).status_code, 404)
        member.crm_access = {}
        member.save(update_fields=["crm_access"])
        self.assertEqual(self.api.get(url, reader_export).status_code, 403)
        self.assertEqual(StockMovement.objects.count(), movement_count)
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_expiry_report_uses_remaining_lots_and_hides_prices_from_stock_readers(self):
        material = self.add(name="=Gloves M", initial="5")["id"]
        day = timezone.localdate(timezone=ZoneInfo(self.business.timezone))

        def receive(code, expires, cost, supplier_name=None):
            details = {"lot_code": code}
            if expires is not None:
                details["expires_on"] = str(day + timedelta(days=expires))
            if cost is not None:
                details["unit_cost"] = cost
            if supplier_name is not None:
                details["supplier_name"] = supplier_name
            line = self.line(material, "4") | {"receipt_details": details}
            return self.post("movements/", self.scope | {"kind": "receipt", "lines": [line]})["items"][0]["id"]

        expired = receive("PAST", -1, "2", supplier_name="=Supplier A")
        receive("TODAY", 0, "3")
        receive("WEEK", 7, None)
        receive("LATER", 8, "99")
        receive("NO-DATE", None, None)
        self.post(f"visit/{self.visit.pk}/", {"business": self.business.pk, "lines": [self.line(material, "2")]})
        self.count([self.line(material, "22") | {"lot_removals": [{"receipt_id": expired, "quantity": "1"}]}])
        url = "/api/stock/expiry/"
        filters = self.scope | {"window": 7}
        report = self.api.get(url, filters)
        self.assertEqual(report.status_code, 200, report.data)
        self.assertEqual(report.data["cost_coverage"], {"known": 3, "missing": 2})
        self.assertEqual(report.data["quality"], {"known": 13, "applicable": 20, "fields": {
            "lot_code": {"known": 5, "applicable": 5}, "expiry": {"known": 4, "applicable": 5},
            "price": {"known": 3, "applicable": 5}, "supplier": {"known": 1, "applicable": 5},
        }})
        self.assertEqual(report.data["totals"], {"expired": 1, "expiring": 2, "later": 1, "unknown": 1,
                                               "priced_risk_lots": 2, "known_risk_cost": "12.00"})
        self.assertEqual([(row["lot_code"], row["state"], Decimal(row["quantity"])) for row in report.data["items"]],
                         [("PAST", "expired", 3), ("TODAY", "expiring", 2), ("WEEK", "expiring", 4),
                          ("LATER", "later", 4), ("NO-DATE", "unknown", 4)])
        self.assertEqual([row["lot_code"] for row in self.api.get(url, filters | {"state": "unknown"}).data["items"]],
                         ["NO-DATE"])
        empty_scope = filters | {"branch": self.other_branch.pk}
        empty = self.api.get(url, empty_scope).data
        self.assertEqual(empty["items"], [])
        self.assertEqual(empty["quality"], {"known": 0, "applicable": 0, "fields": {
            name: {"known": 0, "applicable": 0} for name in ("lot_code", "expiry", "price", "supplier")
        }})
        empty_export = self.api.get(url, empty_scope | {"export_revision": empty["revision"]})
        self.assertEqual(empty_export.status_code, 200)
        self.assertEqual(len(empty_export.content.splitlines()), 1)
        self.assertEqual(self.api.get(url, filters | {"window": 9}).status_code, 400)
        export_scope = filters | {"export_revision": report.data["revision"]}
        exported = self.api.get(url, export_scope | {"after": 999999})
        self.assertEqual(exported.status_code, 200)
        export_rows = list(csv.DictReader(io.StringIO(exported.content.decode("utf-8"))))
        self.assertEqual([row["lot_code"] for row in export_rows], [row["lot_code"] for row in report.data["items"]])
        self.assertEqual(export_rows[0]["material"], "'=Gloves M")
        self.assertEqual(Decimal(export_rows[0]["unit_cost"]), Decimal("2"))
        self.assertEqual((export_rows[0]["supplier_name"], export_rows[0]["supplier_status"]), ("'=Supplier A", "known"))
        self.assertEqual(self.api.get(url, export_scope | {"supplier": "missing"}).status_code, 409)
        missing_supplier = filters | {"supplier": "missing"}
        without_supplier = self.api.get(url, missing_supplier).data
        lots_without_supplier = ["TODAY", "WEEK", "LATER", "NO-DATE"]
        self.assertEqual([row["lot_code"] for row in without_supplier["items"]], lots_without_supplier)
        self.assertEqual(without_supplier["quality"]["fields"]["supplier"], {"known": 0, "applicable": 4})
        supplier_csv = self.api.get(url, missing_supplier | {"export_revision": without_supplier["revision"]})
        self.assertEqual(supplier_csv.status_code, 200)
        supplier_rows = csv.DictReader(io.StringIO(supplier_csv.content.decode("utf-8")))
        self.assertEqual([(row["lot_code"], row["supplier_status"]) for row in supplier_rows],
                         [(code, "missing") for code in lots_without_supplier])
        with patch("apps.procurement.stock.receipt_suppliers_available", return_value=False):
            fallback = self.api.get(url, filters).data
            self.assertIs(fallback["supplier_available"], False)
            self.assertNotIn("supplier", fallback["quality"]["fields"])
            self.assertEqual(self.api.get(url, missing_supplier).status_code, 400)
        self.assertEqual(self.api.get(url, export_scope | {"state": "unknown"}).status_code, 409)
        unknown_scope = filters | {"state": "unknown"}
        unknown_report = self.api.get(url, unknown_scope).data
        export_unknown = self.api.get(url, unknown_scope | {"export_revision": unknown_report["revision"]})
        unknown_rows = list(csv.DictReader(io.StringIO(export_unknown.content.decode("utf-8"))))
        self.assertEqual([row["lot_code"] for row in unknown_rows], ["NO-DATE"])
        price_scope = filters | {"state": "expiring", "price": "missing"}
        price_report = self.api.get(url, price_scope).data
        self.assertEqual(price_report["cost_coverage"], {"known": 1, "missing": 1})
        self.assertEqual((price_report["quality"]["known"], price_report["quality"]["applicable"]), (2, 4))
        self.assertEqual([(row["lot_code"], row["unit_cost"]) for row in price_report["items"]], [("WEEK", None)])
        price_export = self.api.get(url, price_scope | {"export_revision": price_report["revision"]})
        self.assertEqual(price_export.status_code, 200)
        exported_prices = list(csv.DictReader(io.StringIO(price_export.content.decode("utf-8"))))
        self.assertEqual([(row["lot_code"], row["unit_cost"]) for row in exported_prices], [("WEEK", "")])
        self.assertEqual(self.api.get(url, price_scope | {"price": "known",
            "export_revision": price_report["revision"]}).status_code, 409)
        with patch("apps.procurement.stock_expiry.MAX_EXPORT_ROWS", 1):
            self.assertTrue(self.api.get(url, price_scope).data["export_available"])
            self.assertFalse(self.api.get(url, price_scope | {"price": ""}).data["export_available"])
        with patch("apps.procurement.stock_expiry.MAX_EXPORT_ROWS", 2):
            self.assertFalse(self.api.get(url, filters).data["export_available"])
            self.assertEqual(self.api.get(url, export_scope).status_code, 400)
        receive("NEW", 6, None)
        self.assertEqual(self.api.get(url, export_scope).status_code, 409)
        receive("FREE", 20, "0.00")
        free_result = self.api.get(url, filters | {"price": "known", "state": "later"}).data
        self.assertEqual([(row["lot_code"], Decimal(row["unit_cost"])) for row in free_result["items"]],
                         [("LATER", Decimal("99")), ("FREE", Decimal("0"))])
        self.assertEqual(free_result["quality"]["fields"]["price"], {"known": 2, "applicable": 2})

        reader = get_user_model().objects.create_user(username="expiry-stock-reader", email="expiry-reader@example.test")
        member = BusinessMember.objects.create(business=self.business, user=reader, role="specialist",
            crm_access={"clinic_services": {"view": "business"}})
        BranchAccess.objects.create(member=member).branches.add(self.branch)
        self.api.force_authenticate(reader)
        reader_report = self.api.get(url, filters)
        self.assertEqual(reader_report.status_code, 200, reader_report.data)
        self.assertNotIn("unit_cost", reader_report.data["items"][0])
        self.assertNotIn("cost_coverage", reader_report.data)
        self.assertNotIn("known_risk_cost", reader_report.data["totals"])
        self.assertNotIn("price", reader_report.data["quality"]["fields"])
        self.assertEqual(reader_report.data["quality"]["applicable"], 21)
        reader_export = self.api.get(url, filters | {"export_revision": reader_report.data["revision"]})
        self.assertEqual(reader_export.status_code, 200)
        self.assertNotIn("unit_cost", csv.DictReader(io.StringIO(reader_export.content.decode("utf-8"))).fieldnames)
        self.assertEqual(self.api.get(url, export_scope).status_code, 409)
        self.assertEqual(self.api.get(url, price_scope).status_code, 403)
        self.assertEqual(self.api.get(url, price_scope | {"export_revision": price_report["revision"]}).status_code, 403)
        self.assertEqual(self.api.get(url, filters | {"branch": self.other_branch.pk}).status_code, 404)
        self.assertEqual(self.api.get(url, filters | {"business": self.other_business.pk}).status_code, 404)
        self.api.force_authenticate(self.doctor)
        self.assertEqual(self.api.get(url, filters).status_code, 403)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_visit_cost_preserves_known_lot_value_and_unknown_cost_after_request_replay(self):
        self.business.financial_source_mode = "manual"
        self.business.save(update_fields=["financial_source_mode"])
        priced = self.add(name="Synthetic priced material", sku="DF06-KNOWN", initial="0")["id"]
        unpriced = self.add(name="Synthetic unpriced material", sku="DF06-UNKNOWN", initial="1")["id"]
        receipt_line = self.line(priced, "2") | {
            "receipt_details": {"lot_code": "DF06-LOT", "unit_cost": "4500.00"},
        }
        receipt = self.post("movements/", self.scope | {
            "kind": "receipt", "lines": [receipt_line],
        })["items"][0]["id"]

        visit_route = f"visit/{self.visit.pk}/"
        consumption = {"business": self.business.pk,
                       "lines": [self.line(priced, "2"), self.line(unpriced, "1")]}
        events = BusinessEvent.all_events.filter(business=self.business, source=FINANCE_ACTIVITY_OUTBOX_SOURCE,
            event_type=EVENT_TYPE)
        logger_name = "zani.stock_consumption_audit"
        with (patch("apps.procurement.stock_consumption_outbox.acknowledge_activity_delivery",
                    side_effect=RuntimeError("Synthetic stock delivery unavailable")),
              self.assertNoLogs(logger_name, level="INFO"), self.captureOnCommitCallbacks(execute=True)):
            self.post(visit_route, consumption, key="df06-issue", expect=500)
        self.assertFalse(events.exists())
        self.assertFalse(StockMovement.objects.filter(appointment=self.visit).exists())
        self.assertFalse(StockLotAllocation.objects.exists())
        self.assertFalse(AuditLog.objects.filter(business=self.business, metadata__kind="stock_consumption").exists())

        with self.assertLogs(logger_name, level="INFO") as recorded, self.captureOnCommitCallbacks(execute=True):
            issued = self.post(visit_route, consumption, key="df06-issue")
            self.assertEqual(self.post(visit_route, consumption, key="df06-issue"), issued)
        self.assertEqual([record.audit_delivery_result for record in recorded.records], ["recorded"])
        movements = StockMovement.objects.filter(appointment=self.visit)
        self.assertEqual(movements.count(), 2)
        self.assertEqual(set(movements.values_list("pk", flat=True)), {row["id"] for row in issued["items"]})
        allocations = StockLotAllocation.objects.filter(movement__in=movements)
        self.assertEqual(allocations.count(), 2)
        known_part = allocations.get(movement__material_id=priced)
        self.assertEqual((known_part.receipt.movement_id, known_part.quantity, known_part.unit_cost),
                         (receipt, Decimal("2"), Decimal("4500.00")))
        unknown_part = allocations.get(movement__material_id=unpriced)
        self.assertIsNone(unknown_part.unit_cost)

        envelope = events.get()
        source_id = issued["items"][0]["id"]
        self.assertEqual(envelope.external_id, str(source_id))
        movement_ids = [row["id"] for row in issued["items"]]
        self.assertEqual(envelope.payload_json, {"movement_ids": movement_ids})
        self.assertFalse(BusinessEvent.objects.filter(source=FINANCE_ACTIVITY_OUTBOX_SOURCE, event_type=EVENT_TYPE).exists())
        audit = AuditLog.objects.filter(business=self.business, metadata__kind="stock_consumption", entity_id=str(source_id))
        original = audit.get()
        with self.assertRaises(CommandError):
            call_command("replay_dental_stock_consumption", business_id=self.other_business.pk, movement_id=source_id)
        with self.assertRaises(CommandError):
            call_command("replay_dental_stock_consumption", business_id=self.business.pk, movement_id=receipt)
        original.delete()
        events.update(payload_json={"movement_ids": [source_id, receipt]})
        with self.assertRaises(CommandError):
            call_command("replay_dental_stock_consumption", business_id=self.business.pk, movement_id=source_id)
        self.assertFalse(audit.exists())
        events.update(payload_json=envelope.payload_json)
        events.update(occurred_at=timezone.now() - timedelta(minutes=30))
        with self.assertLogs(logger_name, level="INFO") as replay, self.captureOnCommitCallbacks(execute=True):
            for _ in range(2):
                call_command("replay_dental_stock_consumption", business_id=self.business.pk, movement_id=source_id)
        formatted = [JsonLogFormatter().format(record) for record in replay.records]
        payloads = [json.loads(record) for record in formatted]
        self.assertEqual([event["audit_delivery_result"] for event in payloads], ["restored", "already_present"])
        self.assertTrue(all(event["event_age_ms"] >= 30 * 60 * 1000 for event in payloads))
        self.assertTrue(all({"movement_ids", "business_id", "appointment_id", "unit_cost"}.isdisjoint(event) for event in payloads))
        restored = audit.get()
        self.assertEqual((restored.created_at, restored.actor_id), (original.created_at, original.actor_id))
        self.assertEqual(events.get().processed_at, envelope.processed_at)
        self.assertEqual(restored.metadata["movement_ids"], movement_ids)
        self.assertEqual(set(movements.values_list("pk", flat=True)), set(movement_ids))
        self.assertEqual(set(allocations.values_list("pk", flat=True)), {known_part.pk, unknown_part.pk})
        self.assertEqual([Decimal(self.row(material)["quantity"]) for material in (priced, unpriced)], [0, 0])

        date = str(timezone.localdate(timezone=ZoneInfo(self.business.timezone)))
        params = self.scope | {"start": date, "end": date, "visit": self.visit.pk}
        url = "/api/analytics/reports/material-costs/"
        report = self.api.get(url, params)
        self.assertEqual(report.status_code, 200, report.data)
        self.assertEqual(Decimal(report.data["known_cost"]), Decimal("9000.00"))
        self.assertEqual(report.data["incomplete_visits"], 1)
        row, = report.data["rows"]
        self.assertEqual(row["status"], "partial")
        parts = {part["movement"]: part for part in row["parts"]}
        self.assertEqual(Decimal(parts[known_part.movement_id]["cost"]), Decimal("9000.00"))
        self.assertEqual(parts[known_part.movement_id]["receipt"], receipt)
        self.assertEqual(parts[known_part.movement_id]["material_id"], priced)
        self.assertIsNone(parts[unknown_part.movement_id]["cost"])
        self.assertEqual(parts[unknown_part.movement_id]["material_id"], unpriced)
        history = self.api.get(f"/api/stock/{unpriced}/history/", self.scope | {"movement": unknown_part.movement_id})
        self.assertEqual(history.status_code, 200, history.data)
        self.assertEqual([row["id"] for row in history.data["items"]], [unknown_part.movement_id])
        mismatched = self.api.get(f"/api/stock/{priced}/history/", self.scope | {"movement": unknown_part.movement_id})
        self.assertEqual(mismatched.data, {"items": [], "next": None})
        download = self.api.get(url, params | {"export_revision": report.data["revision"]})
        self.assertEqual(download.status_code, 200)
        costs = [line["cost"] for line in csv.DictReader(io.StringIO(download.content.decode("utf-8")))]
        self.assertEqual(len(costs), 2)
        self.assertIn("", costs)
        self.assertEqual(sum(Decimal(cost) for cost in costs if cost), Decimal("9000.00"))

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_visit_chooses_usable_lots_by_expiration_then_falls_back_without_a_price(self):
        self.business.financial_source_mode = "manual"
        self.business.save(update_fields=["financial_source_mode"])
        material = self.add(initial="1")["id"]
        today = timezone.localdate()
        cost_url = "/api/analytics/reports/material-costs/"
        period = {"business": self.business.pk, "start": str(today), "end": str(today)}

        def cost_report(**params):
            return self.api.get(cost_url, period | params)

        draft = Appointment.objects.create(business=self.business, branch=self.branch, client=self.visit.client,
            start_at=timezone.now() + timedelta(days=1), end_at=timezone.now() + timedelta(days=1, minutes=30))
        AppointmentBookingPreparation.objects.create(token=uuid4(), appointment=draft, prepared_by=self.owner,
            kind=AppointmentBookingPreparation.Kind.MATERIALS,
            payload={"branch": self.branch.pk, "lines": [{"material": material, "quantity": "1"}]})

        def receive(code, days, cost, quantity):
            return self.post("movements/", self.scope | {"kind": "receipt",
                "lines": [self.line(material, quantity) | {"receipt_details": {
                    "lot_code": code, "expires_on": str(today + timedelta(days=days)), "unit_cost": cost,
                }}]})["items"][0]["id"]

        late = receive("LATER", 20, "5.00", "2")
        expired = receive("EXPIRED", -3, "1.00", "4")
        early = receive("EARLIER", 10, "7.50", "2")
        second_doctor = Resource.objects.create(business=self.business, name="Second scheduled specialist",
                                               resource_type=Resource.ResourceTypes.STAFF)
        room = Resource.objects.create(business=self.business, branch=self.branch, name="Second treatment room",
                                       resource_type=Resource.ResourceTypes.ROOM)
        AppointmentResource.objects.create(appointment=self.visit, resource=room, resource_name=room.name)
        self.visit.second_resource = second_doctor
        self.visit.second_room = room
        self.visit.save(update_fields=["second_resource", "second_room"])
        empty = cost_report()
        self.assertEqual(empty.status_code, 200, empty.data)
        self.assertEqual(empty.data["rows"], [])
        self.assertIsNone(empty.data["known_cost"])
        url = f"visit/{self.visit.pk}/"
        visit_scope = {"business": self.business.pk}
        available = self.api.get(f"/api/stock/{url}catalog/", visit_scope)
        self.assertEqual(available.status_code, 200, available.data)
        self.assertEqual(Decimal(available.data["items"][0]["quantity"]), Decimal(5))
        inventory = self.row(material)
        self.assertEqual((Decimal(inventory["quantity"]), Decimal(inventory["quantity_without_expired_lots"])), (9, 5))
        elsewhere = self.row(material, branch=self.other_branch.pk)
        self.assertEqual((Decimal(elsewhere["quantity"]), Decimal(elsewhere["quantity_without_expired_lots"])), (0, 0))
        self.post(url, visit_scope | {"lines": [self.line(material, "6")]}, expect=400)
        self.assertFalse(StockLotAllocation.objects.exists())
        self.assertEqual(Decimal(self.row(material)["quantity"]), Decimal(9))

        first = visit_scope | {"lines": [self.line(material, "3")]}
        issue = self.post(url, first, key="issue-lots")["items"][0]["id"]
        self.post(url, first, key="issue-lots")
        self.assertEqual(list(StockLotAllocation.objects.order_by("pk").values_list(
            "receipt__movement_id", "quantity", "unit_cost")), [(early, Decimal(2), Decimal("7.50")),
                                                                  (late, Decimal(1), Decimal(5))])
        priced = cost_report().data
        self.assertEqual(Decimal(priced["known_cost"]), Decimal("20.00"))
        self.assertEqual(priced["rows"][0]["status"], "known")
        self.assertEqual([(part["movement"], part["receipt"], Decimal(part["cost"]))
                          for part in priced["rows"][0]["parts"]],
                         [(issue, early, Decimal("15.00")), (issue, late, Decimal("5.00"))])
        self.post(url, visit_scope | {"lines": [self.line(material, "2")]})
        partial = cost_report()
        self.assertEqual(partial["Cache-Control"], "private, no-store")
        self.assertEqual(Decimal(partial.data["known_cost"]), Decimal("25.00"))
        self.assertEqual(partial.data["incomplete_visits"], 1)
        self.assertEqual(len(partial.data["rows"]), 1)
        visit_cost = partial.data["rows"][0]
        self.assertEqual((visit_cost["visit"], visit_cost["status"]), (self.visit.pk, "partial"))
        unpriced = next(part for part in visit_cost["parts"] if part["cost"] is None)
        self.assertEqual(Decimal(unpriced["quantity"]), Decimal(1))
        self.assertIsNone(unpriced["unit_cost"])
        self.assertEqual(cost_report(branch=self.other_branch.pk).data["rows"], [])
        self.assertEqual(cost_report(visit=draft.pk).data["rows"], [])
        self.assertEqual(cost_report(status="known").data["rows"], [])
        self.assertEqual(len(cost_report(status="partial").data["rows"]), 1)
        filters = {"client": self.visit.client_id, "specialist": second_doctor.pk, "service": self.visit.service_id, "room": room.pk}
        by_visit = cost_report(**filters)
        self.assertEqual(by_visit.data["rows"], partial.data["rows"])
        self.assertEqual(by_visit.data["known_cost"], partial.data["known_cost"])
        self.assertEqual(by_visit.data["rooms"], [{"id": room.pk, "name": room.name}])
        selected_export = cost_report(**filters, export_revision=by_visit.data["revision"])
        selected_rows = list(csv.DictReader(io.StringIO(selected_export.content.decode("utf-8"))))
        self.assertEqual({row["filter_specialist"] for row in selected_rows}, {str(second_doctor.pk)})
        self.assertEqual(cost_report(**filters, export_revision=partial.data["revision"]).status_code, 409)
        stranger = Resource.objects.create(business=self.other_business, name="Foreign room", resource_type="room")
        self.assertEqual(cost_report(room=stranger.pk).status_code, 400)
        summary = self.api.get("/api/analytics/reports/finance-overview/", period)
        self.assertEqual(summary.status_code, 200, summary.data)
        self.assertEqual(summary.data["metrics"]["material_costs"],
            {"state": "partial", "amount": partial.data["known_cost"], "count": 1, "unknown": 1})
        foreign_branch = Branch.objects.create(business=self.other_business, name="Foreign")
        self.assertEqual(cost_report(branch=foreign_branch.pk).status_code, 400)
        download = cost_report(export_revision=partial.data["revision"])
        self.assertEqual(download.status_code, 200)
        rows = list(csv.DictReader(io.StringIO(download.content.decode("utf-8"))))
        self.assertEqual(sum(Decimal(row["cost"]) for row in rows if row["cost"]), Decimal(partial.data["known_cost"]))
        self.assertEqual(sum(not row["cost"] for row in rows), 1)
        self.assertEqual(cost_report(export_revision=priced["revision"]).status_code, 409)
        self.assertFalse(StockLotAllocation.objects.filter(receipt__movement_id=expired).exists())
        self.assertTrue(StockLotAllocation.objects.filter(receipt__isnull=True, unit_cost__isnull=True,
                                                          quantity=Decimal(1)).exists())
        no_usable = self.api.get(f"/api/stock/{url}catalog/", visit_scope)
        self.assertEqual(no_usable.data["items"], [])
        inventory = self.row(material)
        self.assertEqual((Decimal(inventory["quantity"]), Decimal(inventory["quantity_without_expired_lots"])), (4, 0))
        owner = self.api.get(f"/api/stock/{url}", visit_scope)
        self.assertEqual(owner.data["items"][0]["cost_status"], "partial")
        self.assertEqual(Decimal(owner.data["items"][1]["recorded_cost"]), Decimal("20.00"))
        self.assertEqual(owner.data["items"][1]["cost_status"], "known")
        self.assertIn("no-store", owner["Cache-Control"])
        with override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=False):
            self.post(url, visit_scope | {"lines": [self.line(material, "1")]}, expect=400)
            self.assertEqual(Decimal(self.row(material)["quantity"]), Decimal(4))
            lots = self.api.get(f"/api/stock/{material}/lots/", self.scope)
            self.assertEqual(lots.data["items"][0]["receipt_id"], expired)
            decrease = self.line(material, "3")
            self.count([decrease], expect=400)
            self.count([decrease | {"lot_removals": [{"receipt_id": early, "quantity": "1"}]}], expect=400)
            self.count([decrease | {"lot_removals": [{"receipt_id": expired, "quantity": "1"}]}])
            self.assertEqual(Decimal(self.row(material)["quantity"]), Decimal(3))
            self.assertEqual(StockLotAllocation.objects.get(receipt__movement_id=expired).movement.kind,
                             StockMovement.Kinds.COUNT)
        self.assertEqual(cost_report().data["revision"], partial.data["revision"])
        self.api.force_authenticate(self.doctor)
        clinician = self.api.get(f"/api/stock/{url}", visit_scope)
        self.assertEqual(clinician.status_code, 200, clinician.data)
        self.assertNotIn("recorded_cost", clinician.data["items"][0])
        self.assertNotIn("unit_cost", clinician.data["items"][0]["lot_allocations"][0])
        self.assertEqual(self.api.get(f"/api/stock/{material}/lots/", self.scope).status_code, 403)
        self.assertEqual(cost_report().status_code, 403)
        self.api.force_authenticate(self.foreign)
        self.assertEqual(cost_report().status_code, 403)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_visit_cost_revenue_matches_posted_charges_without_repeating_the_visit_amount_in_csv(self):
        self.business.financial_source_mode = "manual"
        self.business.save(update_fields=["financial_source_mode"])
        material = self.add(initial="10")["id"]
        for code, price in (("BOOKED-A", "4.00"), ("BOOKED-B", "5.00")):
            self.post("movements/", self.scope | {"kind": "receipt", "lines": [
                self.line(material, "1") | {"receipt_details": {"lot_code": code, "unit_cost": price}},
            ]})
        visits = [self.visit]
        for _ in range(3):
            visits.append(Appointment.objects.create(business=self.business, branch=self.branch, client=self.visit.client,
                service=self.visit.service, start_at=self.visit.start_at, end_at=self.visit.end_at, status="completed"))
        for visit, quantity in zip(visits, ("2", "1", "1", "1"), strict=True):
            self.post(f"visit/{visit.pk}/", {"business": self.business.pk, "lines": [self.line(material, quantity)]})
        profile = PatientProfile.objects.create(business=self.business, client=self.visit.client, created_by=self.owner)
        record = DentalMedicalRecord.objects.create(business=self.business, patient=profile, number="COST-01", opened_by=self.owner)
        clinician = BusinessMember.objects.get(business=self.business, user=self.doctor)

        def source(visit):
            encounter = MedicalEncounter.objects.create(
                business=self.business, patient=profile, record=record, appointment=visit, branch=self.branch,
                primary_clinician=clinician, started_at=visit.start_at, ended_at=visit.end_at,
                finalized_at=visit.end_at, finalized_by=self.doctor, state="finalized",
            )
            return MedicalEncounterRevision.objects.create(encounter=encounter, revision=1, author=self.doctor,
                                                           content_encrypted="synthetic")

        booked, calculated, planned, unknown = visits
        now = timezone.now()
        day = timezone.localdate(now, timezone=ZoneInfo(self.business.timezone))
        url = "/api/analytics/reports/material-costs/"
        scope = self.scope | {"start": day, "end": day}
        before = self.api.get(url, scope).data["revision"]
        booked.booked_price = Decimal("180.00")
        booked.save(update_fields=["booked_price"])
        BookingPriceBasis.objects.create(appointment=booked, service=booked.service, amount=Decimal("180.00"), currency="KZT")
        record_booked_visit_event(booked, version=source(booked), items=[{"service_id": booked.service_id}],
                                  service_ended_at=now, actor=self.owner)
        calculation = VisitCalculation.objects.create(appointment=calculated, source=source(calculated),
            currency="KZT", total=Decimal("45.00"), lines=[], confirmed_by=self.owner)
        record_recognized_visit_event(calculation)
        plan = VisitPlan.objects.create(business=self.business, client=planned.client,
                                       responsible_user=self.owner, created_by=self.owner)
        terms = PlanTerms.objects.create(plan=plan, revision=1, mode="per_visit", currency="KZT", total=Decimal("80.00"),
            lines=[], composition={}, reason="Synthetic price", consent=True, actor=self.owner)
        step = VisitPlanStep.objects.create(plan=plan, appointment=planned, service=planned.service, position=1)
        source(planned)
        record_plan_charge_event(step, terms, amount=Decimal("80.00"), completed_at=now, actor=self.owner)
        correction = PlanCompletionCorrection.objects.create(step=step, terms=terms, removed_price=Decimal("80.00"),
                                                              released_amount=0, reason="Synthetic reversal", actor=self.owner)
        reverse_plan_charge_event(correction)
        paid = Payment.objects.create(business=self.business, client=unknown.client, appointment=unknown, amount=Decimal("40.00"),
            kind="receipt", currency="KZT", method="cash", occurred_at=now, submission_id=uuid4(),
            request_hash="synthetic cost report receipt")
        record_manual_payment_event(paid)

        report = self.api.get(url, scope)
        self.assertEqual(report.status_code, 200, report.data)
        self.assertEqual({row["visit"]: (row["recognized_revenue"], row["revenue_fact_count"]) for row in report.data["rows"]},
                         {booked.pk: ("180.00", 1), calculated.pk: ("45.00", 1), planned.pk: ("0.00", 2), unknown.pk: (None, 0)})
        self.assertEqual(self.api.get(url, scope | {"branch": self.other_branch.pk}).data["rows"], [])
        self.assertEqual(self.api.get(url, scope | {"export_revision": before}).status_code, 409)
        export_request = scope | {"export_revision": report.data["revision"]}
        file = self.api.get(url, export_request)
        lines = list(csv.DictReader(io.StringIO(file.content.decode("utf-8"))))
        self.assertEqual([row["visit_recognized_revenue"] for row in lines if row["visit"] == str(booked.pk)], ["180.00", ""])
        self.assertEqual(sum(Decimal(row["visit_recognized_revenue"]) for row in lines if row["visit_recognized_revenue"]),
                         Decimal("225.00"))
        self.api.force_authenticate(self.doctor)
        self.assertEqual(self.api.get(url, export_request).status_code, 403)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_visit_cost_report_distinguishes_zero_from_unknown_across_branches(self):
        self.business.financial_source_mode = "manual"
        self.business.save(update_fields=["financial_source_mode"])
        material = self.add(initial="1")["id"]
        second_scope = self.scope | {"branch": self.other_branch.pk}
        second = Appointment.objects.create(
            business=self.business, branch=self.other_branch, client=self.visit.client,
            start_at=self.visit.start_at, end_at=self.visit.end_at, status=Appointment.Statuses.COMPLETED,
        )
        second_line = {"material": material, "quantity": "1",
                       "revision": self.row(material, branch=self.other_branch.pk)["revision"]}
        self.post("movements/", second_scope | {"kind": "receipt", "lines": [
            second_line | {"receipt_details": {"lot_code": "ZERO", "unit_cost": "0.00"}}]})
        self.post(f"visit/{self.visit.pk}/", {"business": self.business.pk, "lines": [self.line(material, "1")]})
        second_line["revision"] = self.row(material, branch=self.other_branch.pk)["revision"]
        self.post(f"visit/{second.pk}/", {"business": self.business.pk, "lines": [second_line]})

        url = "/api/analytics/reports/material-costs/"
        response = self.api.get(url, {"business": self.business.pk})
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(Decimal(response.data["known_cost"]), Decimal(0))
        statuses = {row["branch"]: (row["visit"], row["status"]) for row in response.data["rows"]}
        self.assertEqual(statuses, {self.branch.pk: (self.visit.pk, "unknown"),
                                    self.other_branch.pk: (second.pk, "known")})
        first = self.api.get(url, self.scope)
        self.assertEqual(first.data["incomplete_visits"], 1)
        self.assertIsNone(first.data["known_cost"])
        self.assertEqual(len(first.data["rows"]), 1)
        priced = self.api.get(url, second_scope)
        self.assertEqual(priced.data["incomplete_visits"], 0)
        self.assertEqual(Decimal(priced.data["rows"][0]["parts"][0]["cost"]), Decimal(0))
        bad_range = self.api.get(url, {"business": self.business.pk, "start": "2026-12-02", "end": "2026-12-01"})
        self.assertEqual(bad_range.status_code, 400)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_untracked_stock_issued_without_attributing_historical_price(self):
        material = self.add(initial="0")["id"]
        with override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=False):
            historical = StockMovement.objects.create(branch=self.branch, material_id=material,
                kind=StockMovement.Kinds.RECEIPT, previous=0, quantity=2)
            StockReceiptDetails.objects.create(movement=historical, currency="KZT", unit_cost=Decimal("80.00"))
        self.post(f"visit/{self.visit.pk}/", {"business": self.business.pk, "lines": [self.line(material, "1")]})
        self.assertIsNone(StockLotAllocation.objects.get().receipt_id)
        self.assertIsNone(StockLotAllocation.objects.get().unit_cost)

    def test_inventory_is_atomic_and_sku_unique_without_case(self):
        first = self.add()["id"]
        second = self.add(name="Masks", sku="MSK")["id"]
        self.add(sku="gl-m", expect=400)
        self.count([self.line(first, "2"), self.line(second, "1.125")], expect=400)
        self.assertEqual(Decimal(self.row(first)["quantity"]), 10)
        self.assertEqual(StockMovement.objects.count(), 2)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_receipt_records_optional_details_once_and_keeps_cost_private(self):
        material = self.add()["id"]
        line = self.line(material, "5") | {"receipt_details": {
            "lot_code": "LOT-17", "expires_on": "2027-06-30", "unit_cost": "4500.1250", "supplier_name": "Supplier A"}}
        receipt = self.scope | {"kind": "receipt", "lines": [line]}
        saved = self.post("movements/", receipt, key="lot-receipt")
        self.assertEqual(self.post("movements/", receipt, key="lot-receipt"), saved)
        self.assertEqual(Decimal(self.row(material)["quantity"]), Decimal("15"))
        details = StockReceiptDetails.objects.get()
        self.assertEqual(details.movement_id, saved["items"][0]["id"])
        self.assertEqual(StockReceiptSupplier.objects.get(movement=details.movement).name, "Supplier A")
        self.assertNotIn("receipt_details", saved["items"][0])
        history_url = f"/api/stock/{material}/history/"
        history = self.api.get(history_url, self.scope)
        self.assertEqual(history.data["items"][0]["receipt_details"], {
            "lot_code": "LOT-17", "expires_on": details.expires_on, "supplier_name": "Supplier A",
            "unit_cost": "4500.1250", "currency": "KZT"})
        self.assertIn("no-store", history["Cache-Control"])

        staff = get_user_model().objects.create_user(username="receiving-staff", role="business_manager")
        member = BusinessMember.objects.create(business=self.business, user=staff, role="manager",
            crm_access={"clinic_services": {"view": "business", "update": "business"}})
        BranchAccess.objects.create(member=member).branches.add(self.branch)
        next_line = self.line(material, "2")
        self.api.force_authenticate(staff)
        hidden = self.api.get(history_url, self.scope)
        self.assertEqual(hidden.status_code, 200, hidden.data)
        self.assertNotIn("unit_cost", hidden.data["items"][0]["receipt_details"])
        self.assertEqual(hidden.data["items"][0]["receipt_details"]["supplier_name"], "Supplier A")
        self.assertEqual(self.api.get(history_url, self.scope | {"branch": self.other_branch.pk}).status_code, 404)
        self.count([next_line | {"receipt_details": {"lot_code": "LOT-17"}}], expect=400)
        self.post("movements/", receipt | {"lines": [next_line | {"receipt_details": {"unit_cost": "0.00"}}]}, expect=403)
        self.post("movements/", receipt | {"lines": [next_line]})
        self.assertEqual(StockReceiptDetails.objects.count(), 1)
        unknown = self.api.get(history_url, self.scope).data["items"][0]
        self.assertEqual(unknown["receipt_details"], {"lot_code": None, "expires_on": None, "supplier_name": None})

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_manual_receipt_before_optional_supplier_migration_keeps_unknown_fields(self):
        material = self.add(initial="0")["id"]
        with patch("apps.procurement.stock.receipt_suppliers_available", return_value=False):
            context = self.api.get("/api/stock/context/", {"business": self.business.pk})
            self.assertIs(context.data["can_add_receipt_supplier"], False)
            scope = self.scope | {"kind": "receipt"}
            line = self.line(material, "2")
            self.post("movements/", scope | {"lines": [line | {"receipt_details": {"supplier_name": "Supplier B"}}]}, expect=409)
            self.post("movements/", scope | {"lines": [line]})
            payload = self.api.get(f"/api/stock/{material}/history/", self.scope).data["items"][0]
            self.assertEqual(payload["receipt_details"], {
                "lot_code": None, "expires_on": None, "supplier_name": None, "unit_cost": None, "currency": None,
            })
            self.assertEqual(Decimal(self.row(material)["quantity"]), 2)
        self.assertFalse(StockReceiptSupplier.objects.exists())

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_receipt_details_roll_back_with_quantity_and_audit(self):
        material = self.add()["id"]
        line = self.line(material, "5") | {"receipt_details": {"unit_cost": "0"}}
        payload = self.scope | {"kind": "receipt", "lines": [line]}
        with patch("apps.procurement.stock.write_actor_audit_log", side_effect=RuntimeError("Audit unavailable")) as audit:
            self.post("movements/", payload, expect=500)
        audit.assert_called_once()
        self.assertEqual(Decimal(self.row(material)["quantity"]), Decimal("10"))
        self.assertFalse(StockReceiptDetails.objects.exists())
        self.post("movements/", payload)
        self.assertEqual(StockReceiptDetails.objects.get().unit_cost, Decimal("0"))

    def test_actual_visit_consumption_and_replay(self):
        material = self.add()["id"]
        payload = {"business": self.business.pk, "lines": [self.line(material, "3")]}
        visit_path = f"visit/{self.visit.pk}/"
        self.api.force_authenticate(self.doctor)
        catalog = self.api.get(f"/api/stock/{visit_path}catalog/", {"business": self.business.pk})
        self.assertEqual(catalog.status_code, 200, catalog.data)
        self.assertEqual(catalog.data["items"][0]["id"], material)
        posted = self.post(visit_path, payload, key="same-visit")
        self.assertEqual(posted["items"][0]["actor"], self.doctor.full_name)
        self.assertEqual(self.post(visit_path, payload, key="same-visit"), posted)
        self.assertEqual(self.api.get("/api/stock/context/", {"business": self.business.pk}).status_code, 403)
        self.api.force_authenticate(self.owner)
        self.assertEqual(Decimal(self.row(material)["quantity"]), 7)
        self.post(visit_path, payload | {"lines": [self.line(material, "8")]}, expect=400)
        self.visit.status = "cancelled"
        self.visit.save(update_fields=["status"])
        self.post(visit_path, payload | {"lines": [self.line(material, "1")]}, expect=403)
        self.assertEqual(StockMovement.objects.filter(appointment=self.visit).count(), 1)

    def test_permissions_tenant_and_appointment_branch(self):
        material = self.add()["id"]
        payload = {"business": self.business.pk, "lines": [self.line(material, "1")]}
        self.api.force_authenticate(self.foreign)
        self.assertEqual(self.api.get("/api/stock/", self.scope).status_code, 404)
        self.post(f"visit/{self.visit.pk}/", payload | {"business": self.other_business.pk}, expect=404)
        self.api.force_authenticate(self.doctor)
        self.post("movements/", self.scope | {"kind": "count", "lines": payload["lines"]}, expect=403)
        self.visit.branch = self.other_branch
        self.visit.save(update_fields=["branch"])
        self.post(f"visit/{self.visit.pk}/", payload, expect=403)


    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_confirmed_return_preserves_original_cost_and_makes_the_same_lot_available(self):
        self.business.financial_source_mode = "manual"
        self.business.save(update_fields=["financial_source_mode"])
        material = self.add(initial="0")["id"]
        zone = ZoneInfo(self.business.timezone)
        today = timezone.localdate(timezone=zone)

        def receipt(code, days, cost):
            return self.post("movements/", self.scope | {"kind": "receipt", "lines": [self.line(material, "2") | {
                "receipt_details": {"lot_code": code, "expires_on": str(today + timedelta(days=days)), "unit_cost": cost}
            }]})["items"][0]["id"]

        early, late = receipt("EARLY", 10, "7.50"), receipt("LATER", 20, "13.00")
        visit_path = f"visit/{self.visit.pk}/"
        scope = {"business": self.business.pk}
        original = self.post(visit_path, scope | {"lines": [self.line(material, "3")]})["items"][0]["id"]
        StockMovement.objects.filter(pk=original).update(created_at=timezone.now() - timedelta(days=1))
        yesterday = today - timedelta(days=1)
        cost_url = "/api/analytics/reports/material-costs/"
        past = scope | {"start": str(yesterday), "end": str(yesterday)}
        before = self.api.get(cost_url, past).data
        self.assertEqual(Decimal(before["known_cost"]), Decimal("28.00"))
        self.assertFalse(StockReturnSource.objects.exists())
        path = f"{visit_path}return/"
        options = self.api.get(f"/api/stock/{path}", scope | {"movement": original}).data["items"]
        sources = {row["receipt_id"]: row for row in options}
        self.assertEqual(set(sources), {early, late})
        self.assertNotIn("unit_cost", sources[early])
        request = scope | {"source": sources[early]["id"], "quantity": "1", "reason": "Unused material was inspected.",
                           "physically_confirmed": True}
        created = self.post(path, request, key="confirmed-return")
        self.assertEqual(self.post(path, request, key="confirmed-return")["id"], created["id"])
        self.post(path, request | {"quantity": "2"}, expect=409)
        self.assertEqual(Decimal(self.row(material)["quantity"]), Decimal(2))
        self.assertEqual(Decimal(self.row(material, branch=self.other_branch.pk)["quantity"]), 0)
        history = self.api.get(f"/api/stock/{visit_path}", scope).data["items"]
        self.assertEqual((history[0]["kind"], history[0]["source_movement"]), ("return", original))
        self.assertEqual(Decimal(history[0]["recorded_cost"]), Decimal("-7.50"))
        self.assertEqual(history[0]["lot_allocations"][0]["receipt_id"], early)
        after = self.api.get(cost_url, past).data
        self.assertEqual(after["revision"], before["revision"])
        today_scope = scope | {"start": str(today), "end": str(today)}
        costs = self.api.get(cost_url, today_scope).data
        self.assertEqual(costs["coverage"], "issued_and_returned_materials")
        self.assertEqual(Decimal(costs["known_cost"]), Decimal("-7.50"))
        exported = self.api.get(cost_url, today_scope | {"export_revision": costs["revision"]})
        self.assertEqual(exported.status_code, 200)
        row = next(csv.DictReader(io.StringIO(exported.content.decode("utf-8"))))
        self.assertEqual((row["kind"], row["source_movement"], Decimal(row["cost"])), ("return", str(original), Decimal("-7.50")))
        reused = self.post(visit_path, scope | {"lines": [self.line(material, "1")]})["items"][0]["id"]
        self.assertEqual(StockLotAllocation.objects.get(movement_id=reused).receipt.movement_id, early)
        self.assertEqual(AuditLog.objects.filter(business=self.business, metadata__kind="stock_return").count(), 1)
        self.assertFalse(Payment.objects.filter(business=self.business).exists())
        self.assertFalse(FinancialEvent.objects.filter(business=self.business).exists())

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_return_requires_permissions_physical_confirmation_and_an_open_date(self):
        material = self.add(initial="0")["id"]
        receipt = self.post("movements/", self.scope | {"kind": "receipt", "lines": [
            self.line(material, "2") | {"receipt_details": {"lot_code": "UNKNOWN-COST"}},
        ]})["items"][0]["id"]
        scope = {"business": self.business.pk}
        visit_path = f"visit/{self.visit.pk}/"
        original = self.post(visit_path, scope | {"lines": [self.line(material, "2")]})["items"][0]["id"]
        source = StockLotAllocation.objects.get(movement_id=original)
        path = f"{visit_path}return/"
        request = scope | {"source": source.pk, "quantity": "1", "reason": "Inspected return", "physically_confirmed": True}
        self.post(path, request | {"physically_confirmed": False}, expect=400)
        self.post(path, request | {"quantity": "0.5"}, expect=400)
        self.api.force_authenticate(self.doctor)
        self.post(path, request, expect=403)
        self.api.force_authenticate(self.foreign)
        self.post(path, request, expect=404)
        self.api.force_authenticate(self.owner)
        other_visit = Appointment.objects.create(business=self.business, branch=self.other_branch, client=self.visit.client,
            service=self.visit.service, status="completed", start_at=self.visit.start_at, end_at=self.visit.end_at)
        self.post(f"visit/{other_visit.pk}/return/", request, expect=404)
        today = timezone.localdate(timezone=ZoneInfo(self.business.timezone))
        details = StockReceiptDetails.objects.filter(movement_id=receipt)
        details.update(expires_on=today - timedelta(days=1))
        self.post(path, request, expect=409)
        details.update(expires_on=today)
        period = FinancialPeriod.objects.create(business=self.business, start=today, end=today + timedelta(days=1),
            business_timezone=self.business.timezone, created_by=self.owner, closed_at=timezone.now(), closed_by=self.owner,
            closed_report={})
        self.post(path, request, expect=409)
        period.closed_at = None
        period.closed_by = None
        period.closed_report = None
        period.save(update_fields=["closed_at", "closed_by", "closed_report"])
        with patch("apps.procurement.stock_returns.write_actor_audit_log", side_effect=RuntimeError("Audit unavailable")):
            self.post(path, request, key="recover-return", expect=500)
        self.assertFalse(StockReturnSource.objects.exists())
        self.assertEqual(Decimal(self.row(material)["quantity"]), 0)
        self.post(path, request, key="recover-return")
        self.assertIsNone(StockLotAllocation.objects.get(movement__kind=StockMovement.Kinds.RETURN).unit_cost)


@skipUnless(connection.vendor == "postgresql", "Row locking requires PostgreSQL")
class StockConcurrencyTests(TransactionTestCase):
    def test_parallel_branch_limit_edits_share_one_revision(self):
        InternalStockTests.setUpTestData.__func__(type(self))
        material = stock.add_material(actor=self.owner, business=self.business, branch=self.branch,
            fields={"name": "Synthetic limits", "sku": "", "barcode": "", "category": "", "unit": "piece"}).resource
        barrier = Barrier(2, timeout=10)

        def save(maximum):
            close_old_connections()
            try:
                api = APIClient()
                api.force_authenticate(self.owner)
                barrier.wait()
                response = api.post(f"/api/stock/{material.pk}/branch-limits/", {"business": self.business.pk,
                    "branch": self.branch.pk, "expected_revision": 0, "minimum": "1", "maximum": maximum},
                    format="json", HTTP_IDEMPOTENCY_KEY=uuid4().hex)
                return response.status_code, Decimal(maximum)
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            commands = [pool.submit(save, maximum) for maximum in ("5", "7")]
            accepted, rejected = sorted(command.result(timeout=20) for command in commands)
        self.assertEqual((accepted[0], rejected[0]), (200, 409))
        limits = StockMaterialBranchLimits.objects.get(material=material, branch=self.branch)
        self.assertEqual((limits.maximum, limits.revision), (accepted[1], 1))
        self.assertEqual(AuditLog.objects.filter(metadata__kind="stock_material_branch_limits_changed").count(), 1)
        self.assertFalse(StockMovement.objects.exists())

    def test_parallel_issue_returns_one_label_and_records_one_audit(self):
        InternalStockTests.setUpTestData.__func__(type(self))
        material = stock.add_material(actor=self.owner, business=self.business, branch=self.branch,
            fields={"name": "Synthetic material label", "sku": "", "barcode": "", "category": "", "unit": "piece"}).resource
        barrier = Barrier(2, timeout=10)

        def issue():
            close_old_connections()
            try:
                api = APIClient()
                api.force_authenticate(self.owner)
                barrier.wait()
                response = api.post(f"/api/stock/{material.pk}/label/", {"business": self.business.pk,
                    "branch": self.branch.pk}, format="json")
                return response.status_code, response.data
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            commands = [pool.submit(issue) for _ in range(2)]
            results = [command.result(timeout=20) for command in commands]
        code = str(StockMaterialLabel.objects.get(material=material).code)
        self.assertEqual(results, [(200, {"code": code}), (200, {"code": code})])
        self.assertEqual(AuditLog.objects.filter(metadata__kind="stock_material_label_issued").count(), 1)
        self.assertFalse(StockMovement.objects.exists())

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_recording_expired_opening_and_using_receipt_cannot_both_succeed(self):
        InternalStockTests.setUpTestData.__func__(type(self))
        now = timezone.now()
        today = timezone.localdate(now, ZoneInfo(self.business.timezone))
        material = stock.add_material(actor=self.owner, business=self.business, branch=self.branch,
            fields={"name": "Concurrent opening", "sku": "", "barcode": "", "category": "", "unit": "piece"}).resource
        with patch("django.utils.timezone.now", return_value=now - timedelta(days=3)):
            received = stock.post_movements(actor=self.owner, business=self.business, branch=self.branch,
                kind=StockMovement.Kinds.RECEIPT, lines=[{"material": material.pk, "quantity": Decimal(2), "revision": 0,
                    "receipt_details": {"lot_code": "OPEN-RACE", "expires_on": today + timedelta(days=5)}}]).resource
        opening = {"business": self.business.pk, "branch": self.branch.pk, "receipt": received.pk,
            "opened_on": (today - timedelta(days=2)).isoformat(), "usable_through": (today - timedelta(days=1)).isoformat(),
            "source": "Synthetic manufacturer instruction", "whole_receipt_confirmed": True}
        use = {"business": self.business.pk, "lines": [{"material": material.pk, "quantity": "1", "revision": received.pk}]}
        barrier = Barrier(2, timeout=10)

        def post(endpoint, payload):
            close_old_connections()
            try:
                api = APIClient()
                api.force_authenticate(self.owner)
                barrier.wait()
                return api.post(f"/api/stock/{endpoint}/", payload, format="json",
                                HTTP_IDEMPOTENCY_KEY=uuid4().hex).status_code
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            change = pool.submit(post, f"{material.pk}/receipt-opening", opening)
            consume = pool.submit(post, f"visit/{self.visit.pk}", use)
            result = (change.result(timeout=20), consume.result(timeout=20))
        self.assertIn(result, ((200, 400), (409, 201)))
        self.assertEqual(AuditLog.objects.filter(metadata__kind=stock.RECEIPT_OPENING_AUDIT_KIND).count(), int(result[0] == 200))
        self.assertEqual(StockLotAllocation.objects.count(), int(result[1] == 201))

    def test_concurrent_first_writes_accept_only_one_catalog_packaging_version(self):
        InternalStockTests.setUpTestData.__func__(type(self))
        material = stock.add_material(actor=self.owner, business=self.business, branch=self.branch,
            fields={"name": "Concurrent package", "sku": "", "barcode": "", "category": "", "unit": "piece"}).resource
        barrier = Barrier(2, timeout=10)

        def change(factor):
            close_old_connections()
            try:
                api = APIClient()
                api.force_authenticate(self.owner)
                barrier.wait()
                response = api.post(f"/api/stock/{material.pk}/purchase-packaging/", {
                    "business": self.business.pk, "branch": self.branch.pk, "expected_revision": 0, "units_per_package": factor,
                }, format="json", HTTP_IDEMPOTENCY_KEY=uuid4().hex)
                return response.status_code
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = [pool.submit(change, factor) for factor in ("10", "12")]
            self.assertEqual(sorted(result.result(timeout=20) for result in results), [200, 409])
        audit = AuditLog.objects.get(metadata__kind="stock_purchase_packaging_changed")
        material.refresh_from_db()
        self.assertEqual((audit.metadata["after"]["revision"], material.purchase_packaging.revision), (1, 1))
        self.assertFalse(StockMovement.objects.exists())

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_confirming_expired_lot_and_issuing_it_cannot_both_succeed(self):
        InternalStockTests.setUpTestData.__func__(type(self))
        material = stock.add_material(actor=self.owner, business=self.business, branch=self.branch,
            fields={"name": "Concurrent expiry", "sku": "", "barcode": "", "category": "", "unit": "piece"}).resource
        received = stock.post_movements(actor=self.owner, business=self.business, branch=self.branch,
            kind=StockMovement.Kinds.RECEIPT, lines=[{"material": material.pk, "quantity": Decimal(1),
                "revision": 0, "receipt_details": {"lot_code": "RACE-EXPIRY"}}]).resource
        barrier = Barrier(2, timeout=10)

        def post(endpoint, payload):
            close_old_connections()
            try:
                api = APIClient()
                api.force_authenticate(self.owner)
                barrier.wait()
                return api.post(f"/api/stock/{endpoint}/", payload, format="json",
                                HTTP_IDEMPOTENCY_KEY=uuid4().hex).status_code
            finally:
                connections.close_all()

        scope = {"business": self.business.pk}
        date = timezone.localdate(timezone=ZoneInfo(self.business.timezone)) - timedelta(days=1)
        with ThreadPoolExecutor(max_workers=2) as pool:
            clarify = pool.submit(post, f"{material.pk}/receipt-expiry", scope | {"branch": self.branch.pk,
                "receipt": received.pk, "expires_on": date.isoformat(), "reason": "Packaging checked"})
            issue = pool.submit(post, f"visit/{self.visit.pk}", scope | {"lines": [
                {"material": material.pk, "quantity": "1", "revision": received.pk}]})
            status = (clarify.result(timeout=20), issue.result(timeout=20))

        self.assertIn(status, ((200, 400), (409, 201)))
        self.assertEqual(StockReceiptDetails.objects.get(movement=received).expires_on, date if status[0] == 200 else None)
        self.assertEqual(StockLotAllocation.objects.count(), int(status[1] == 201))

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_parallel_receipt_metadata_clarifications_keep_single_confirmed_value(self):
        InternalStockTests.setUpTestData.__func__(type(self))
        material = stock.add_material(actor=self.owner, business=self.business, branch=self.branch,
            fields={"name": "Concurrent lot number", "sku": "", "barcode": "", "category": "", "unit": "piece"}).resource
        receipt = stock.post_movements(actor=self.owner, business=self.business, branch=self.branch,
            kind=StockMovement.Kinds.RECEIPT, lines=[{"material": material.pk, "quantity": Decimal(2), "revision": 0}]).resource
        cases = (
            ("receipt-lot-code", StockReceiptDetails, "lot_code", stock.RECEIPT_LOT_CODE_AUDIT_KIND),
            ("receipt-supplier", StockReceiptSupplier, "name", stock.RECEIPT_SUPPLIER_AUDIT_KIND),
        )
        for endpoint, model, field, audit_kind in cases:
            with self.subTest(endpoint=endpoint):
                barrier = Barrier(2, timeout=10)
                payload_field = "supplier_name" if model is StockReceiptSupplier else field

                def confirm(value):
                    close_old_connections()
                    try:
                        api = APIClient()
                        api.force_authenticate(self.owner)
                        barrier.wait()
                        response = api.post(f"/api/stock/{material.pk}/{endpoint}/", {
                            "business": self.business.pk, "branch": self.branch.pk, "receipt": receipt.pk,
                            payload_field: value, "reason": "Original paperwork",
                        }, format="json", HTTP_IDEMPOTENCY_KEY=uuid4().hex)
                        return response.status_code, value
                    finally:
                        connections.close_all()

                with ThreadPoolExecutor(max_workers=2) as pool:
                    changes = [pool.submit(confirm, value) for value in ("FIRST", "SECOND")]
                    accepted, rejected = sorted(change.result(timeout=20) for change in changes)
                self.assertEqual((accepted[0], rejected[0]), (200, 409))
                self.assertEqual(getattr(model.objects.get(movement=receipt), field), accepted[1])
                self.assertEqual(AuditLog.objects.get(metadata__kind=audit_kind).metadata[payload_field], accepted[1])
        self.assertEqual(StockMovement.objects.count(), 1)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_parallel_supplier_batch_confirmation_saves_each_receipt_once(self):
        InternalStockTests.setUpTestData.__func__(type(self))
        receipts = []
        for code in ("PART-A", "PART-B"):
            material = stock.add_material(actor=self.owner, business=self.business, branch=self.branch, fields={
                "name": code, "sku": code, "barcode": "", "category": "", "unit": "piece",
            }).resource
            receipt = stock.post_movements(actor=self.owner, business=self.business, branch=self.branch,
                kind=StockMovement.Kinds.RECEIPT, lines=[{"material": material.pk, "quantity": Decimal(2), "revision": 0,
                                                         "receipt_details": {"lot_code": code}}]).resource
            receipts.append(receipt.pk)
        payload = {"business": self.business.pk, "branch": self.branch.pk, "receipts": receipts,
                   "supplier_name": "Batched supplier", "reason": "Checked invoice"}
        api = APIClient()
        api.force_authenticate(self.owner)
        checked = api.post("/api/stock/receipt-suppliers-preview/", payload, format="json")
        self.assertEqual(checked.status_code, 200, checked.data)
        payload["confirmation"] = checked.data["confirmation"]
        barrier = Barrier(2, timeout=10)

        def confirm(key):
            close_old_connections()
            try:
                client = APIClient()
                client.force_authenticate(self.owner)
                barrier.wait()
                return client.post("/api/stock/receipt-suppliers-confirm/", payload, format="json",
                                   HTTP_IDEMPOTENCY_KEY=key).status_code
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = [pool.submit(confirm, key) for key in ("confirm-a", "confirm-b")]
            self.assertEqual(sorted(result.result(timeout=20) for result in results), [200, 409])
        self.assertEqual(StockMovement.objects.count(), 2)
        self.assertEqual(StockReceiptSupplier.objects.count(), 2)
        self.assertEqual(AuditLog.objects.filter(metadata__kind=stock.RECEIPT_SUPPLIER_AUDIT_KIND).count(), 2)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_expiry_batch_and_linked_usage_cannot_both_change_the_same_receipt(self):
        InternalStockTests.setUpTestData.__func__(type(self))
        receipts = []
        for code in ("EXPIRE-A", "EXPIRE-B"):
            material = stock.add_material(actor=self.owner, business=self.business, branch=self.branch, fields={
                "name": code, "sku": code, "barcode": "", "category": "", "unit": "piece",
            }).resource
            receipts.append(stock.post_movements(actor=self.owner, business=self.business, branch=self.branch,
                kind=StockMovement.Kinds.RECEIPT, lines=[{"material": material.pk, "quantity": Decimal(2), "revision": 0,
                                                         "receipt_details": {"lot_code": code}}]).resource)
        expired = timezone.localdate(timezone=ZoneInfo(self.business.timezone)) - timedelta(days=1)
        scope = {"business": self.business.pk}
        payload = scope | {"branch": self.branch.pk, "receipts": [receipt.pk for receipt in receipts],
                           "expires_on": expired.isoformat(), "reason": "Check packaging"}
        api = APIClient()
        api.force_authenticate(self.owner)
        preview = api.post("/api/stock/receipt-expiries-preview/", payload, format="json")
        self.assertEqual(preview.status_code, 200, preview.data)
        payload["confirmation"] = preview.data["confirmation"]
        barrier = Barrier(2, timeout=10)

        def post(path, data):
            close_old_connections()
            try:
                client = APIClient()
                client.force_authenticate(self.owner)
                barrier.wait()
                return client.post(path, data, format="json", HTTP_IDEMPOTENCY_KEY=uuid4().hex).status_code
            finally:
                connections.close_all()

        first = receipts[0]
        with ThreadPoolExecutor(max_workers=2) as pool:
            confirm = pool.submit(post, "/api/stock/receipt-expiries-confirm/", payload)
            issue = pool.submit(post, f"/api/stock/visit/{self.visit.pk}/", scope | {
                "lines": [{"material": first.material_id, "revision": first.pk, "quantity": "1"}],
            })
            result = (confirm.result(timeout=20), issue.result(timeout=20))
        self.assertIn(result, ((200, 400), (409, 201)))
        self.assertEqual(list(StockReceiptDetails.objects.filter(movement__in=receipts)
                              .order_by("movement_id").values_list("expires_on", flat=True)),
                         [expired, expired] if result[0] == 200 else [None, None])
        self.assertEqual(AuditLog.objects.filter(metadata__kind=stock.RECEIPT_EXPIRY_AUDIT_KIND).count(),
                         2 if result[0] == 200 else 0)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_parallel_receipt_replay_posts_once_and_rejects_changed_payload(self):
        InternalStockTests.setUpTestData.__func__(type(self))
        material = stock.add_material(actor=self.owner, business=self.business, branch=self.branch,
            fields={"name": "Concurrent receipt", "sku": "", "barcode": "", "category": "", "unit": "piece"}).resource
        line = {"material": material.pk, "quantity": "2", "revision": 0, "receipt_details": {"lot_code": "ONE-RECEIPT"}}
        payload = {"business": self.business.pk, "branch": self.branch.pk, "kind": "receipt", "lines": [line]}
        barrier = Barrier(2, timeout=10)

        def post(data, *, concurrently=False):
            close_old_connections()
            try:
                client = APIClient()
                client.force_authenticate(self.owner)
                if concurrently:
                    barrier.wait()
                response = client.post("/api/stock/movements/", data, format="json",
                                       HTTP_IDEMPOTENCY_KEY="same-receipt-two-devices")
                return response.status_code, response.data
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            replies = [pool.submit(post, payload, concurrently=True) for _ in range(2)]
            first, second = (reply.result(timeout=20) for reply in replies)

        self.assertIn(sorted([first[0], second[0]]), [[201, 201], [201, 409]])
        receipt = StockMovement.objects.get(material=material, branch=self.branch, kind="receipt")
        self.assertEqual(receipt.quantity, Decimal("2"))
        self.assertEqual(StockReceiptDetails.objects.get(movement=receipt).lot_code, "ONE-RECEIPT")
        saved_reply = post(payload)
        self.assertEqual(saved_reply[0], 201)
        self.assertEqual(saved_reply[1]["items"][0]["id"], receipt.pk)
        for status, result in (first, second):
            if status == 201:
                self.assertEqual(result, saved_reply[1])
            else:
                self.assertEqual(result["code"], "idempotency_conflict")
        self.assertEqual(StockMovement.objects.filter(material=material).count(), 1)
        conflict_status, conflict = post(payload | {"lines": [line | {"quantity": "3"}]})
        self.assertEqual((conflict_status, conflict["code"]), (409, "idempotency_conflict"))
        self.assertEqual(StockMovement.objects.filter(material=material).count(), 1)
        self.assertEqual(AuditLog.objects.filter(business=self.business, metadata__kind="stock_receipt").count(), 1)
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())

    def test_only_one_write_from_the_same_version_can_change_stock(self):
        InternalStockTests.setUpTestData.__func__(type(self))
        material = stock.add_material(actor=self.owner, business=self.business, branch=self.branch,
            fields={"name": "Concurrent stock", "sku": "", "barcode": "", "category": "", "unit": "piece"},
            initial=Decimal(10)).resource
        opening = StockMovement.objects.get(material=material)
        barrier = Barrier(2, timeout=10)

        def post(quantity):
            close_old_connections()
            try:
                barrier.wait()
                stock.post_movements(actor=self.owner, business=self.business, branch=self.branch,
                    kind=StockMovement.Kinds.COUNT, lines=[{"material": material.pk, "quantity": Decimal(quantity), "revision": opening.pk}])
                return "saved"
            except stock.StaleStock:
                return "stale"
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertCountEqual(pool.map(post, (8, 12)), ["saved", "stale"])
        self.assertEqual(StockMovement.objects.filter(material=material).count(), 2)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_one_lot_cannot_be_issued_twice_by_distinct_visit_transactions(self):
        InternalStockTests.setUpTestData.__func__(type(self))
        material = stock.add_material(actor=self.owner, business=self.business, branch=self.branch,
            fields={"name": "Tracked lot", "sku": "", "barcode": "", "category": "", "unit": "piece"}).resource
        received = stock.post_movements(actor=self.owner, business=self.business, branch=self.branch,
            kind=StockMovement.Kinds.RECEIPT, lines=[{"material": material.pk, "quantity": Decimal(1),
                "revision": 0, "receipt_details": {"lot_code": "ONE", "unit_cost": Decimal("12.50")}}]).resource
        other = Appointment.objects.create(business=self.business, branch=self.branch, client=self.visit.client,
            service=self.visit.service, status="completed", start_at=self.visit.start_at - timedelta(days=1),
            end_at=self.visit.end_at - timedelta(days=1))
        barrier = Barrier(2, timeout=10)

        def issue(visit_id):
            close_old_connections()
            try:
                barrier.wait()
                stock.post_movements(actor=self.owner, business=self.business, branch=self.branch,
                    kind=StockMovement.Kinds.CONSUMPTION, appointment_id=visit_id,
                    lines=[{"material": material.pk, "quantity": Decimal(1), "revision": received.pk}])
                return "saved"
            except stock.StaleStock:
                return "stale"
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertCountEqual(pool.map(issue, (self.visit.pk, other.pk)), ["saved", "stale"])
        self.assertEqual(StockLotAllocation.objects.get().receipt.movement_id, received.pk)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_parallel_replay_restores_one_stock_issue_audit(self):
        InternalStockTests.setUpTestData.__func__(type(self))
        material = stock.add_material(actor=self.owner, business=self.business, branch=self.branch,
            fields={"name": "Replay stock", "sku": "", "barcode": "", "category": "", "unit": "piece"},
            initial=Decimal(2)).resource
        opening = StockMovement.objects.get(material=material)
        api = APIClient()
        api.force_authenticate(self.owner)
        issued = api.post(f"/api/stock/visit/{self.visit.pk}/", {
            "business": self.business.pk, "lines": [{"material": material.pk, "quantity": "1", "revision": opening.pk}],
        }, format="json", HTTP_IDEMPOTENCY_KEY=uuid4().hex)
        self.assertEqual(issued.status_code, 201, issued.data)
        issue = StockMovement.objects.get(pk=issued.data["items"][0]["id"])
        audit = AuditLog.objects.filter(business=self.business, entity_type="StockMovement", entity_id=str(issue.pk),
            metadata__kind="stock_consumption")
        audit.get().delete()
        barrier = Barrier(2, timeout=10)

        def replay(_):
            close_old_connections()
            try:
                barrier.wait()
                return replay_consumption_audit(business_id=self.business.pk, movement_id=issue.pk)
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertCountEqual(pool.map(replay, range(2)), [True, False])
        self.assertEqual(audit.count(), 1)
        self.assertEqual(StockMovement.objects.filter(material=material).count(), 2)
        self.assertEqual(StockLotAllocation.objects.filter(movement=issue).count(), 1)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_a_return_cannot_restore_the_same_issued_quantity_twice(self):
        InternalStockTests.setUpTestData.__func__(type(self))
        material = stock.add_material(actor=self.owner, business=self.business, branch=self.branch,
            fields={"name": "Returnable stock", "sku": "", "barcode": "", "category": "", "unit": "piece"}).resource
        receipt = stock.post_movements(actor=self.owner, business=self.business, branch=self.branch,
            kind=StockMovement.Kinds.RECEIPT, lines=[{"material": material.pk, "quantity": Decimal(1),
                "revision": 0, "receipt_details": {"lot_code": "RETURN-ONE"}}]).resource
        issue = stock.post_movements(actor=self.owner, business=self.business, branch=self.branch,
            kind=StockMovement.Kinds.CONSUMPTION, appointment_id=self.visit.pk,
            lines=[{"material": material.pk, "quantity": Decimal(1), "revision": receipt.pk}]).resource
        source = StockLotAllocation.objects.get(movement=issue)
        barrier = Barrier(2, timeout=10)

        def return_one(key):
            close_old_connections()
            try:
                client = APIClient()
                client.force_authenticate(self.owner)
                barrier.wait()
                return client.post(f"/api/stock/visit/{self.visit.pk}/return/", {
                    "business": self.business.pk, "source": source.pk, "quantity": "1", "reason": "Inspected and unused",
                    "physically_confirmed": True,
                }, format="json", HTTP_IDEMPOTENCY_KEY=key).status_code
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertCountEqual(pool.map(return_one, ("return-first", "return-second")), [201, 409])
        self.assertEqual(StockReturnSource.objects.filter(source=source).count(), 1)
        self.assertEqual(StockMovement.objects.filter(material=material).latest("pk").quantity, Decimal("1"))
