from datetime import datetime, time, timedelta
from decimal import Decimal
from unittest.mock import patch
from uuid import uuid4

from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.branches.models import BranchAccess
from apps.businesses.models import BusinessMember, BusinessRole, RolePermission
from apps.core.models import AuditLog
from apps.medical.common_template_services import save_common_template_draft, submit_common_template
from apps.medical.models import MedicalDocument, MedicalRoleAssignment
from apps.medical.template_reviews import decide_template_review
from apps.medical.tests_patient_services import key
from apps.payments.models import FinancialEvent, Payment
from apps.procurement.models import PurchaseRequest, PurchaseRequestHistory
from apps.procurement.stock_models import (
    StockLotAllocation, StockMaterial, StockMaterialLotRequirement, StockMovement, StockReceiptDetails, StockServiceKitVersion,
)

from .booking_preparation import store_booking_preparation
from .models import Appointment, AppointmentBookingPreparation
from .tests_waitlist import ZONE, seed_waitlist_clinic


@override_settings(DENTAL_MEDICAL_RELEASE_ENABLED=True, GOOGLE_CALENDAR_ENABLED=False)
class BookingPreparationTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.business, cls.owner, cls.areas, cls.day, cls.service = seed_waitlist_clinic("preparation")
        cls.north = cls.areas["north"]
        cls.south = cls.areas["south"]
        cls.material = StockMaterial.objects.create(business=cls.business, name="Training mask", unit="piece")
        cls.opening = StockMovement.objects.create(material=cls.material, branch=cls.north["branch"], actor=cls.owner,
            kind="opening", previous=0, quantity=10)
        cls.recipient = cls.member("recipient", ["payments", "clinic_services"], cls.north["branch"])
        cls.reader = cls.member("reader", [], cls.north["branch"])
        cls.other_branch = cls.member("other-branch", ["payments", "clinic_services"], cls.south["branch"])
        _, cls.foreign, _, _, _ = seed_waitlist_clinic("other-preparation")

    @classmethod
    def member(cls, suffix, extra, branch):
        actor = User.objects.create_user(f"preparation-{suffix}", email=f"preparation-{suffix}@example.test")
        role = BusinessRole.objects.create(business=cls.business, name=suffix)
        permissions = {"appointments": ("view", "update"), "clients": ("view",)}
        permissions.update({item: ("view", "create") if item == "payments" else ("view",) for item in extra})
        for resource, actions in permissions.items():
            for action in actions:
                RolePermission.objects.create(business_role=role, resource=resource, action=action, is_allowed=True, scope="business")
        member = BusinessMember.objects.create(business=cls.business, user=actor, role="manager", business_role=role,
            crm_access={resource: dict.fromkeys(actions, "business") for resource, actions in permissions.items()})
        BranchAccess.objects.create(member=member).branches.add(branch)
        return actor

    def setUp(self):
        self.api = APIClient()
        self.api.force_authenticate(self.owner)

    def book(self, preparation, key="prepare-training", **fields):
        start = datetime.combine(self.day, time(10), tzinfo=ZONE)
        return self.api.post("/api/appointments/create-record-with-preparation/", {
            "business": self.business.pk, "client": self.north["patient"].pk, "branch": self.north["branch"].pk,
            "resource": self.north["doctor"].pk, "service": self.service.pk, "start_at": start.isoformat(),
            "calendar_booking": {"room": self.north["room"].pk, "end_at": (start + timedelta(minutes=30)).isoformat()},
            "booking_preparation": preparation,
        } | fields, format="json", HTTP_IDEMPOTENCY_KEY=key)

    def preparation(self):
        return {
            "payment": {"amount": "24.00", "method": "card", "note": "Training cash desk"},
            "materials": {"branch": self.north["branch"].pk, "lines": [{"material": self.material.pk, "quantity": "2"}]},
        }

    def get_preparation(self, visit):
        return self.api.get(f"/api/appointments/{visit}/booking-preparation/")

    def test_stock_prepared_demand_uses_confirmed_future_bookings_in_the_authorized_branch(self):
        watched = StockMaterial.objects.create(business=self.business, name="Training gel", unit="gram", sku="GEL")
        north, south = self.north["branch"], self.south["branch"]
        materials = {"branch": north.pk, "lines": [{"material": self.material.pk, "quantity": "2"}]}
        booked = self.book({"materials": materials}, key="demand-booking")
        self.assertEqual(booked.status_code, 201, booked.data)
        known = booked.data["id"]
        self.assertEqual(self.api.post(f"/api/appointments/{known}/confirm/").status_code, 200)

        today = timezone.localdate(timezone.now(), ZONE)
        boundary = datetime.combine(today + timedelta(days=7), time.min, tzinfo=ZONE)
        next_day = datetime.combine(self.day, time(12), tzinfo=ZONE)

        StockMaterialLotRequirement.objects.create(material=self.material)

        def receive(material, branch, previous, quantity, lot_code, expires_on):
            movement = StockMovement.objects.create(material=material, branch=branch, actor=self.owner,
                kind=StockMovement.Kinds.RECEIPT, previous=previous, quantity=quantity, lot_tracking=True)
            StockReceiptDetails.objects.create(movement=movement, lot_code=lot_code, expires_on=expires_on)

        receive(self.material, north, 10, 14, "expired", today - timedelta(days=1))
        receive(self.material, north, 14, 15, "expires-today", today)
        receive(self.material, north, 15, 17, None, today + timedelta(days=10))
        receive(self.material, south, 0, 11, "south-lot", today + timedelta(days=10))
        receive(watched, north, 0, Decimal("1.25"), "expired-gel", today - timedelta(days=1))
        receive(watched, north, Decimal("1.25"), Decimal("3.5"), None, None)

        def visit(area, at, status=Appointment.Statuses.CONFIRMED, *, archived=False):
            return Appointment.objects.create(business=self.business, branch=area["branch"], client=area["patient"],
                resource=area["doctor"], service=self.service, start_at=at, end_at=at + timedelta(minutes=30),
                status=status, is_archived=archived)

        def prepare(record, quantity, material=self.material):
            store_booking_preparation(actor=self.owner, appointment=record, preparation={"materials": {
                "branch": record.branch_id, "lines": [{"material": material.pk, "quantity": quantity}],
            }})

        prepare(visit(self.north, next_day), None)
        prepare(visit(self.north, next_day + timedelta(hours=1)), None, watched)
        prepare(visit(self.south, next_day), Decimal(9))
        prepare(visit(self.north, boundary), Decimal(8))
        prepare(visit(self.north, timezone.now() - timedelta(minutes=15)), Decimal(8))
        prepare(visit(self.north, next_day, Appointment.Statuses.CREATED), Decimal(8))
        prepare(visit(self.north, next_day, archived=True), Decimal(8))
        visit(self.north, next_day)
        review = visit(self.south, next_day)
        prepare(review, Decimal(7))
        Appointment.objects.filter(pk=review.pk).update(branch=north)

        url = "/api/stock/prepared-demand/"
        scope = {"business": self.business.pk, "branch": north.pk}
        models = StockMovement, FinancialEvent, Payment, PurchaseRequest
        before = {model: model.objects.count() for model in models}
        report = self.api.get(url, scope)
        self.assertEqual(report.status_code, 200, report.data)
        self.assertEqual(report["Cache-Control"], "private, no-store")
        self.assertEqual({"from", "through", "history_from", "history_through", "can_request_purchase", "prepared", "unprepared",
                          "review", "items", "next"}, set(report.data))
        self.assertEqual((report.data["from"], report.data["through"]), (today.isoformat(), (today + timedelta(days=6)).isoformat()))
        self.assertEqual((report.data["prepared"], report.data["unprepared"], report.data["review"]), (3, 1, 1))
        self.assertEqual(report.data["items"], [
            {"material": self.material.pk, "name": self.material.name, "sku": "", "unit": "piece",
             "known_quantity": "2.000", "known_records": 1, "missing_records": 1,
             "usable_today": "1.000", "expiring_quantity": "1.000", "known_shortfall_today": "1.000",
             "visible_inbound_quantity": "0.000",
             "history_issued_quantity": None, "history_returned_quantity": None},
            {"material": watched.pk, "name": watched.name, "sku": "GEL", "unit": "gram",
             "known_quantity": None, "known_records": 0, "missing_records": 1,
             "usable_today": "2.250", "expiring_quantity": "0.000", "known_shortfall_today": None,
             "visible_inbound_quantity": "0.000",
             "history_issued_quantity": None, "history_returned_quantity": None},
        ])
        self.assertEqual(self.api.get(url, scope | {"after": self.material.pk}).data["items"], report.data["items"][1:])
        self.assertEqual(Decimal(self.api.get(url, scope | {"days": 8}).data["items"][0]["known_quantity"]), 10)
        south_report = self.api.get(url, scope | {"branch": south.pk})
        self.assertEqual(Decimal(south_report.data["items"][0]["known_quantity"]), 9)
        self.assertEqual(south_report.data["items"][0]["usable_today"], "11.000")
        self.assertEqual(south_report.data["items"][0]["known_shortfall_today"], "0.000")
        self.assertEqual(south_report.data["items"][0]["expiring_quantity"], "0.000")
        south_last_day = self.api.get(url, scope | {"branch": south.pk, "days": 11})
        self.assertEqual(south_last_day.data["items"][0]["expiring_quantity"], "11.000")
        north_wider = self.api.get(url, scope | {"days": 14})
        self.assertEqual(north_wider.data["items"][0]["expiring_quantity"], "1.000")
        self.assertEqual(self.api.get(url, scope | {"days": 31}).status_code, 400)

        self.api.force_authenticate(self.recipient)
        self.assertEqual(self.api.get(url, scope).status_code, 200)
        self.assertEqual(self.api.get(url, scope | {"branch": south.pk}).status_code, 404)
        member = BusinessMember.objects.get(business=self.business, user=self.recipient)
        member.crm_access["appointments"]["view"] = "own"
        member.save(update_fields=["crm_access"])
        self.assertEqual(self.api.get(url, scope).status_code, 403)
        self.api.force_authenticate(self.reader)
        self.assertEqual(self.api.get(url, scope).status_code, 403)
        self.api.force_authenticate(self.foreign)
        self.assertEqual(self.api.get(url, scope).status_code, 404)

        self.api.force_authenticate(self.owner)
        response = self.api.post(f"/api/appointments/{known}/cancel/", {"reason": "Synthetic cancellation"}, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        after = self.api.get(url, scope).data
        self.assertEqual(after["prepared"], 2)
        self.assertIsNone(after["items"][0]["known_quantity"])
        self.assertIsNone(after["items"][0]["known_shortfall_today"])
        self.assertEqual(after["items"][0]["usable_today"], "1.000")
        self.assertEqual({model: model.objects.count() for model in models}, before)

    def test_prepared_demand_exposes_only_the_current_right_to_submit_an_internal_request(self):
        branch = self.north["branch"]
        plan = self.book({"materials": {"branch": branch.pk, "lines": [{"material": self.material.pk, "quantity": "12"}]}},
                         key="planned-purchase-request")
        self.assertEqual(plan.status_code, 201, plan.data)
        self.assertEqual(self.api.post(f"/api/appointments/{plan.data['id']}/confirm/").status_code, 200)
        report_url = "/api/stock/prepared-demand/"
        report_scope = {"business": self.business.pk, "branch": branch.pk}
        self.assertFalse(self.api.get(report_url, report_scope).data["can_request_purchase"])

        member = BusinessMember.objects.get(business=self.business, user=self.recipient)
        assignment = MedicalRoleAssignment.objects.create(member=member, business_role=member.business_role,
            kind=MedicalRoleAssignment.Kinds.DOCTOR, granted_by=self.owner)
        assignment.branches.add(branch)
        RolePermission.objects.create(business_role=member.business_role, resource="medical_records", action="create",
                                      is_allowed=True, scope="own")
        models = (StockMovement, FinancialEvent, Payment)
        before = {model: model.objects.count() for model in models}
        self.api.force_authenticate(self.recipient)
        report = self.api.get(report_url, report_scope)
        self.assertEqual(report.status_code, 200, report.data)
        self.assertTrue(report.data["can_request_purchase"])
        self.assertFalse(PurchaseRequest.objects.exists())
        line, = report.data["items"]
        self.assertEqual(line["known_shortfall_today"], "2.000")
        payload = {"business_id": self.business.pk, "branch_id": branch.pk, "fields": {
            "material": line["name"], "specification": "", "quantity": line["known_shortfall_today"],
            "unit": "piece", "urgent": False, "needed_by": None, "comment": "Training internal request",
        }}
        command = "/api/procurement/requests/"
        response = self.api.post(command, payload, format="json", HTTP_IDEMPOTENCY_KEY="from-prepared-plan")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["state"], "new")
        self.assertEqual(self.api.post(command, payload, format="json", HTTP_IDEMPOTENCY_KEY="from-prepared-plan").data["id"],
                         response.data["id"])
        self.assertEqual(PurchaseRequest.objects.count(), 1)
        self.assertEqual(PurchaseRequestHistory.objects.count(), 1)
        self.assertEqual({model: model.objects.count() for model in models}, before)

        assignment.kind = MedicalRoleAssignment.Kinds.ASSISTANT
        assignment.save(update_fields=["kind"])
        self.assertFalse(self.api.get(report_url, report_scope).data["can_request_purchase"])
        self.assertEqual(self.api.post(command, payload, format="json", HTTP_IDEMPOTENCY_KEY="after-role-change").status_code, 403)
        self.assertEqual(PurchaseRequest.objects.count(), 1)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_stock_prepared_demand_keeps_visible_inbound_separate_from_received_stock(self):
        north, south = self.north["branch"], self.south["branch"]
        booked = self.book({"materials": {"branch": north.pk, "lines": [{"material": self.material.pk, "quantity": "5"}]}},
                           key="prepared-inbound-booking")
        self.assertEqual(booked.status_code, 201, booked.data)
        self.assertEqual(self.api.post(f"/api/appointments/{booked.data['id']}/confirm/").status_code, 200)

        today = timezone.localdate(timezone.now(), ZONE)
        StockMaterialLotRequirement.objects.create(material=self.material)
        receipt = StockMovement.objects.create(material=self.material, branch=south, actor=self.owner,
            kind=StockMovement.Kinds.RECEIPT, previous=0, quantity=8, lot_tracking=True)
        StockReceiptDetails.objects.create(movement=receipt, lot_code="TRAINING-OUT", expires_on=today)
        business = {"business": self.business.pk}
        scope = business | {"branch": north.pk}

        def dispatch(quantity, revision):
            response = self.api.post("/api/stock-transfers/", business | {"branch": south.pk, "destination": north.pk,
                "receipt": receipt.pk, "revision": revision, "quantity": quantity, "reason": "Training dispatch"},
                format="json", HTTP_IDEMPOTENCY_KEY=uuid4().hex)
            self.assertEqual(response.status_code, 201, response.data)
            return response.data

        def receive(transfer, quantity, expected):
            response = self.api.post(f"/api/stock-transfers/{transfer['id']}/receive/", scope | {
                "quantity": quantity, "expected_received": expected, "physically_confirmed": True,
            }, format="json", HTTP_IDEMPOTENCY_KEY=uuid4().hex)
            self.assertEqual(response.status_code, 201, response.data)

        def quantities():
            models = (StockMovement, FinancialEvent, Payment, PurchaseRequest, AuditLog)
            before = {model: model.objects.count() for model in models}
            response = self.api.get("/api/stock/prepared-demand/", scope)
            self.assertEqual(response.status_code, 200, response.data)
            line, = response.data["items"]
            self.assertEqual({model: model.objects.count() for model in models}, before)
            return tuple(line[key] for key in ("usable_today", "visible_inbound_quantity", "known_shortfall_today"))

        self.assertEqual(quantities(), ("0.000", "0.000", "5.000"))
        first = dispatch("3", receipt.pk)
        second = dispatch("1", first["dispatched_movement"])
        self.assertEqual(quantities(), ("0.000", "4.000", "5.000"))
        with patch("apps.procurement.stock_transfers.available", return_value=False):
            self.assertEqual(quantities(), ("0.000", None, "5.000"))
        tomorrow = datetime.combine(today + timedelta(days=1), time(9), tzinfo=ZONE)
        with patch("apps.procurement.stock_prepared_demand.timezone.now", return_value=tomorrow):
            self.assertEqual(quantities(), ("0.000", "0.000", "5.000"))

        self.api.force_authenticate(self.recipient)
        self.assertEqual(quantities(), ("0.000", "0.000", "5.000"))
        member = BusinessMember.objects.get(business=self.business, user=self.recipient)
        branch_access = BranchAccess.objects.get(member=member)
        branch_access.branches.add(south)
        self.assertEqual(quantities(), ("0.000", "4.000", "5.000"))
        branch_access.branches.remove(south)
        self.assertEqual(quantities(), ("0.000", "0.000", "5.000"))

        self.api.force_authenticate(self.owner)
        receive(first, "1", "0")
        self.assertEqual(quantities(), ("1.000", "3.000", "4.000"))
        receive(first, "2", "1")
        self.assertEqual(quantities(), ("3.000", "1.000", "2.000"))
        receive(second, "1", "0")
        self.assertEqual(quantities(), ("4.000", "0.000", "1.000"))

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_prepared_demand_compares_completed_local_days_of_stock_usage(self):
        north, south = self.north["branch"], self.south["branch"]
        planned = self.book({"materials": {"branch": north.pk, "lines": [{"material": self.material.pk, "quantity": "5"}]}},
                            key="historical-usage-booking")
        self.assertEqual(planned.status_code, 201, planned.data)
        self.assertEqual(self.api.post(f"/api/appointments/{planned.data['id']}/confirm/").status_code, 200)
        visit = self.north["slot"]
        Appointment.objects.filter(pk=visit.pk).update(status=Appointment.Statuses.COMPLETED)
        today = timezone.localdate(timezone.now(), ZONE)
        start = datetime.combine(today - timedelta(days=7), time.min, tzinfo=ZONE)
        end = datetime.combine(today, time.min, tzinfo=ZONE)
        business = {"business": self.business.pk}

        def record(branch, kind, previous, quantity, at, appointment=None):
            movement = StockMovement.objects.create(material=self.material, branch=branch, actor=self.owner,
                kind=kind, previous=previous, quantity=quantity, appointment=appointment)
            StockMovement.objects.filter(pk=movement.pk).update(created_at=at)
            return movement

        kinds = StockMovement.Kinds
        record(north, kinds.CONSUMPTION, 10, 8, start - timedelta(seconds=1), visit)
        receipt = record(north, kinds.RECEIPT, 8, 25, start + timedelta(hours=1))
        StockMovement.objects.filter(pk=receipt.pk).update(lot_tracking=True)
        StockReceiptDetails.objects.create(movement=receipt, lot_code="TRAINING-HISTORY", expires_on=today + timedelta(days=6))
        route = f"/api/stock/visit/{visit.pk}/"
        issue = self.api.post(route, business | {"lines": [{"material": self.material.pk, "quantity": "4",
            "revision": receipt.pk}]}, format="json", HTTP_IDEMPOTENCY_KEY="history-issue")
        self.assertEqual(issue.status_code, 201, issue.data)
        source = StockLotAllocation.objects.get(movement__appointment=visit, receipt__movement=receipt)
        StockMovement.objects.filter(pk=source.movement_id).update(created_at=start)
        url = "/api/stock/prepared-demand/"
        scope = business | {"branch": north.pk}
        self.assertEqual(self.api.get(url, scope).data["items"][0]["expiring_quantity"], "13.000")
        returned = self.api.post(route + "return/", business | {"source": source.pk, "quantity": "1",
            "reason": "Training unused supply", "physically_confirmed": True}, format="json", HTTP_IDEMPOTENCY_KEY="history-return")
        self.assertEqual(returned.status_code, 201, returned.data)
        self.assertEqual(self.api.get(url, scope).data["items"][0]["expiring_quantity"], "14.000")
        StockMovement.objects.filter(appointment=visit, kind=kinds.RETURN).update(created_at=end - timedelta(seconds=1))
        record(north, kinds.COUNT, 22, 20, end - timedelta(hours=2))
        record(north, kinds.CONSUMPTION, 20, 12, end, visit)
        record(south, kinds.CONSUMPTION, 10, 1, start + timedelta(hours=1), self.south["slot"])

        models = (StockMovement, FinancialEvent, Payment, PurchaseRequest, AuditLog)
        before = {model: model.objects.count() for model in models}
        report = self.api.get(url, scope)
        self.assertEqual(report.status_code, 200, report.data)
        self.assertEqual((report.data["history_from"], report.data["history_through"]),
                         (start.date().isoformat(), (today - timedelta(days=1)).isoformat()))
        line, = report.data["items"]
        self.assertEqual((line["known_quantity"], line["history_issued_quantity"], line["history_returned_quantity"]),
                         ("5.000", "4.000", "1.000"))
        wider, = self.api.get(url, scope | {"days": 14}).data["items"]
        self.assertEqual((wider["history_issued_quantity"], wider["history_returned_quantity"]), ("6.000", "1.000"))

        history_url = f"/api/stock/{self.material.pk}/history/"
        history_filters = scope | {"usage_from": report.data["history_from"], "usage_through": report.data["history_through"]}
        history = self.api.get(history_url, history_filters)
        self.assertEqual(history.status_code, 200, history.data)
        self.assertEqual(history["Cache-Control"], "private, no-store")
        returned_row, issued_row = history.data["items"]
        self.assertEqual((returned_row["kind"], Decimal(returned_row["delta"])),
                         (kinds.RETURN, Decimal(line["history_returned_quantity"])))
        self.assertEqual((issued_row["id"], issued_row["kind"], Decimal(issued_row["delta"])),
                         (source.movement_id, kinds.CONSUMPTION, -Decimal(line["history_issued_quantity"])))
        self.assertEqual(self.api.get(history_url, history_filters | {"before": returned_row["id"]}).data["items"], [issued_row])
        self.assertEqual(self.api.get(history_url, scope | {"usage_from": report.data["history_from"]}).status_code, 400)
        self.assertEqual(self.api.get(history_url, history_filters | {"receipt": receipt.pk}).status_code, 400)

        self.api.force_authenticate(self.recipient)
        self.assertEqual(self.api.get(url, business | {"branch": south.pk}).status_code, 404)
        self.assertEqual(self.api.get(history_url, history_filters | {"branch": south.pk}).status_code, 404)
        self.assertEqual(self.api.get(url, scope).data, report.data)
        self.assertEqual(self.api.get(history_url, history_filters).status_code, 200)
        member = BusinessMember.objects.get(business=self.business, user=self.recipient)
        member.crm_access["appointments"]["view"] = "own"
        member.save(update_fields=["crm_access"])
        self.assertEqual(self.api.get(history_url, history_filters).status_code, 403)
        self.assertEqual(self.api.get(history_url, scope).status_code, 200)
        self.assertEqual({model: model.objects.count() for model in models}, before)

    @override_settings(MEDICAL_DATA_KEYS={"test": key(7)}, MEDICAL_DATA_ACTIVE_KEY_ID="test", MEDICAL_IDENTITY_INDEX_KEY=key(8))
    def test_owner_can_select_approved_template_without_a_clinical_role(self):
        head = self.member("doc-head", [], self.north["branch"])
        member = BusinessMember.objects.get(business=self.business, user=head)
        member.crm_access["appointments"]["create"] = "business"
        member.save(update_fields=["crm_access"])
        RolePermission.objects.create(business_role=member.business_role, resource="appointments",
                                      action="create", is_allowed=True, scope="business")
        for action in ("view", "create", "update", "approve"):
            RolePermission.objects.create(business_role=member.business_role, resource="medical_documents",
                                          action=action, is_allowed=True, scope="business")
        MedicalRoleAssignment.objects.create(member=member, business_role=member.business_role, kind="head",
                                              granted_by=self.owner, all_branches=True)

        def draft(title):
            return save_common_template_draft(actor=head, business_id=self.business.pk,
                title=title, text="Synthetic clinical text", idempotency_key=title)[0]

        route = "/api/appointments/booking-preparation-templates/"
        query = {"business": self.business.pk, "branch": self.north["branch"].pk}
        approved = draft("Approved consent")
        pending = draft("Unapproved consent")
        self.assertEqual(self.api.get(route, query).data, {"results": [], "next_before_id": None})
        submit_common_template(actor=head, business_id=self.business.pk, version_id=approved.pk, idempotency_key="submit")
        decide_template_review(actor=head, business_id=self.business.pk, version_id=approved.pk, decision="approved",
                               reason="", idempotency_key="approve")

        result = self.api.get(route, query)
        self.assertEqual(result.status_code, 200, result.data)
        self.assertEqual(result.data, {"results": [{"version_id": approved.pk, "revision": 1, "title": "Approved consent"}],
                                       "next_before_id": None})
        self.assertEqual(result.headers["Cache-Control"], "no-store, private")
        self.assertFalse(MedicalRoleAssignment.objects.filter(member__user=self.owner).exists())
        clinical = self.api.get("/api/medical/document-templates/approved/", {"business_id": self.business.pk})
        self.assertEqual(clinical.status_code, 403, clinical.data)
        self.assertEqual(self.book({"template": pending.pk}, key="unapproved").status_code, 409)
        saved = self.book({"template": approved.pk})
        self.assertEqual(saved.status_code, 201, saved.data)
        visit = saved.data["id"]
        preparation = self.get_preparation(visit).data["template"]
        self.assertEqual(preparation["version_id"], approved.pk)
        self.assertTrue(preparation["can_discard"])
        self.assertFalse(MedicalDocument.objects.exists())

        self.api.force_authenticate(head)
        self.assertEqual(self.api.get(route, query).data, result.data)
        self.assertEqual(self.api.get(route, query | {"branch": self.south["branch"].pk}).status_code, 403)
        self.api.force_authenticate(self.north["actor"])
        self.assertEqual(self.api.get(route, query).status_code, 403)
        self.api.force_authenticate(self.reader)
        self.assertEqual(self.get_preparation(visit).data, {})
        self.api.force_authenticate(self.foreign)
        self.assertEqual(self.api.get(route, query).status_code, 403)

    def test_preparation_shares_exact_visit_only_under_current_permissions(self):
        received = self.book(self.preparation())
        self.assertEqual(received.status_code, 201, received.data)
        visit = received.data["id"]
        self.assertEqual(self.book(self.preparation()).data["id"], visit)
        self.assertEqual(AppointmentBookingPreparation.objects.filter(appointment_id=visit).count(), 2)
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(StockMovement.objects.filter(appointment_id=visit).exists())
        self.assertFalse(MedicalDocument.objects.exists())

        self.api.force_authenticate(self.recipient)
        result = self.get_preparation(visit)
        self.assertEqual(result.status_code, 200, result.data)
        self.assertEqual(result.data["payment"]["note"], "Training cash desk")
        self.assertEqual(result.data["materials"]["items"][0]["quantity"], "2.000")
        self.assertEqual(self.get_preparation(self.north["slot"].pk).data, {})
        self.api.force_authenticate(self.reader)
        self.assertEqual(self.get_preparation(visit).data, {})
        for actor in (self.other_branch, self.foreign):
            self.api.force_authenticate(actor)
            self.assertIn(self.get_preparation(visit).status_code, (403, 404))

    def test_invalid_material_rolls_back_the_visit_and_other_preparation(self):
        payload = self.preparation()
        payload["materials"]["lines"][0]["quantity"] = "1.500"
        result = self.book(payload)
        self.assertEqual(result.status_code, 400, result.data)
        self.assertFalse(AppointmentBookingPreparation.objects.exists())
        self.assertFalse(Appointment.objects.filter(client=self.north["patient"]).exists())

    def test_payment_uses_preparation_once_and_replays_exact_command(self):
        visit = self.book(self.preparation()).data["id"]
        token = self.get_preparation(visit).data["payment"]["token"]
        data = {"business": self.business.pk, "client": self.north["patient"].pk, "appointment": visit,
                "submission_id": str(uuid4()), "amount": "24", "occurred_at": timezone.now().isoformat(),
                "currency": self.business.currency, "method": "card", "preparation_token": str(token)}
        self.api.force_authenticate(self.recipient)
        result = self.api.post("/api/client-payments/", data, format="json")
        self.assertEqual(result.status_code, 201, result.data)
        self.assertEqual(self.api.post("/api/client-payments/", data, format="json").data["id"], result.data["id"])
        self.api.force_authenticate(self.owner)
        stale = self.api.post("/api/client-payments/", data | {"submission_id": str(uuid4())}, format="json")
        self.assertEqual(stale.status_code, 409, stale.data)
        self.assertEqual(stale.data["code"], "booking_preparation_changed")
        self.assertEqual(Payment.objects.filter(appointment_id=visit).count(), 1)
        self.assertEqual(set(self.get_preparation(visit).data), {"materials"})

    def test_stock_keeps_preparation_on_failure_and_consumes_it_on_success(self):
        visit = self.book(self.preparation()).data["id"]
        Appointment.objects.filter(pk=visit).update(status=Appointment.Statuses.COMPLETED)
        token = str(self.get_preparation(visit).data["materials"]["token"])
        data = {"business": self.business.pk, "preparation_token": token,
                "lines": [{"material": self.material.pk, "quantity": "2", "revision": 0}]}
        route = f"/api/stock/visit/{visit}/"
        failed = self.api.post(route, data, format="json", HTTP_IDEMPOTENCY_KEY="stale-material")
        self.assertEqual(failed.status_code, 409, failed.data)
        self.assertIn("materials", self.get_preparation(visit).data)
        data["lines"][0]["revision"] = self.opening.pk
        saved = self.api.post(route, data, format="json", HTTP_IDEMPOTENCY_KEY="consume-prepared")
        self.assertEqual(saved.status_code, 201, saved.data)
        self.assertEqual(self.api.post(route, data, format="json", HTTP_IDEMPOTENCY_KEY="consume-prepared").data, saved.data)
        self.assertNotIn("materials", self.get_preparation(visit).data)
        self.assertEqual(StockMovement.objects.get(appointment_id=visit).quantity, 8)

    def test_versioned_kit_prepares_exact_visit_and_audits_adjusted_consumption(self):
        second = StockMaterial.objects.create(business=self.business, name="Training gauze", unit="piece")
        second_opening = StockMovement.objects.create(material=second, branch=self.north["branch"],
            actor=self.owner, kind="opening", previous=0, quantity=5)
        route = "/api/stock/material-kits/"
        scope = {"business": self.business.pk, "branch": self.north["branch"].pk, "service": self.service.pk}
        lines = [{"material": self.material.pk, "quantity": "2"}, {"material": second.pk, "quantity": "1"}]

        def save(name, revision, key, **options):
            return self.api.post(route, scope | {"name": name, "expected_revision": revision, "lines": lines} | options,
                                 format="json", HTTP_IDEMPOTENCY_KEY=key)

        first = save("Training kit", 0, "kit-first")
        self.assertEqual(first.status_code, 201, first.data)
        self.assertEqual(save("Training kit", 0, "kit-first").data, first.data)
        changed_lines = [lines[0] | {"quantity": "4"}, lines[1]]
        second_version = save("Training kit", 1, "kit-second", lines=changed_lines)
        self.assertEqual(second_version.status_code, 201, second_version.data)
        self.assertEqual(save("Stale revision", 1, "kit-stale").status_code, 409)
        versions = self.api.get(route, scope)
        self.assertEqual([item["revision"] for item in versions.data["items"]], [2, 1])
        self.assertEqual(versions.headers["Cache-Control"], "private, no-store")
        self.assertEqual(self.api.get(route, scope | {"before": second_version.data["id"]}).data["items"][0]["id"], first.data["id"])
        self.assertEqual(StockServiceKitVersion.objects.get(pk=first.data["id"]).lines[0]["quantity"], "2.000")
        self.assertEqual(save("Foreign materials", 2, "kit-missing-material", lines=[{"material": 999999, "quantity": "1"}]).status_code, 400)
        with patch("apps.procurement.stock_kits.kit_schema_available", return_value=False):
            self.assertFalse(self.api.get(route, scope).data["available"])
            self.assertEqual(save("New kit", 2, "kit-schema-missing").status_code, 409)
        elsewhere = save("South kit", 0, "kit-different-branch", branch=self.south["branch"].pk)
        self.assertEqual(elsewhere.status_code, 201, elsewhere.data)
        self.api.force_authenticate(self.recipient)
        self.assertEqual(self.api.get(route, scope).status_code, 200)
        branch_versions = self.api.get(route, {key: value for key, value in scope.items() if key != "service"})
        self.assertEqual([item["id"] for item in branch_versions.data["items"]], [second_version.data["id"], first.data["id"]])
        self.assertEqual(branch_versions.data["items"][0]["service_name"], self.service.name)
        self.assertEqual(save("Read only", 2, "kit-viewer").status_code, 403)
        self.api.force_authenticate(self.reader)
        self.assertEqual(self.api.get(route, scope).status_code, 403)
        self.api.force_authenticate(self.other_branch)
        self.assertEqual(self.api.get(route, scope).status_code, 404)
        self.api.force_authenticate(self.foreign)
        self.assertEqual(self.api.get(route, scope).status_code, 404)

        self.api.force_authenticate(self.owner)
        preparation = {"materials": {"branch": scope["branch"], "lines": lines, "kit_version": elsewhere.data["id"]}}
        self.assertEqual(self.book(preparation, key="wrong-kit-branch").status_code, 409)
        preparation["materials"]["kit_version"] = first.data["id"]
        reason_only = {"service": None, "booking_reason": "Synthetic preparation"}
        booked = self.book(preparation, key="book-with-kit", **reason_only)
        self.assertEqual(booked.status_code, 201, booked.data)
        visit = booked.data["id"]
        self.assertIsNone(Appointment.objects.get(pk=visit).service_id)
        self.assertEqual(self.book(preparation, key="book-with-kit", **reason_only).data["id"], visit)
        self.assertFalse(StockMovement.objects.filter(appointment_id=visit).exists())
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())
        prepared = self.get_preparation(visit).data["materials"]
        self.assertEqual(prepared["kit"], first.data)
        self.assertEqual(prepared["items"][0]["quantity"], "2.000")

        Appointment.objects.filter(pk=visit).update(status=Appointment.Statuses.COMPLETED)
        movement_route = f"/api/stock/visit/{visit}/"
        body = {"business": self.business.pk, "preparation_token": str(prepared["token"]),
                "lines": [{"material": self.material.pk, "quantity": "3", "revision": 0},
                          {"material": second.pk, "quantity": "1", "revision": second_opening.pk}]}
        failed = self.api.post(movement_route, body, format="json", HTTP_IDEMPOTENCY_KEY="kit-invalid-consumption")
        self.assertEqual(failed.status_code, 409, failed.data)
        self.assertTrue(self.get_preparation(visit).data["materials"]["available"])
        self.assertFalse(AuditLog.objects.filter(metadata__kind="stock_service_kit_consumption").exists())
        body["lines"][0]["revision"] = self.opening.pk
        posted = self.api.post(movement_route, body, format="json", HTTP_IDEMPOTENCY_KEY="kit-consumption")
        self.assertEqual(posted.status_code, 201, posted.data)
        self.assertEqual(self.api.post(movement_route, body, format="json", HTTP_IDEMPOTENCY_KEY="kit-consumption").data, posted.data)
        self.assertNotIn("materials", self.get_preparation(visit).data)
        audit = AuditLog.objects.get(metadata__kind="stock_service_kit_consumption", entity_id=str(visit))
        self.assertEqual(audit.metadata["kit"], first.data)
        self.assertEqual([Decimal(item["quantity"]) for item in audit.metadata["prepared"]], [2, 1])
        self.assertEqual([Decimal(item["quantity"]) for item in audit.metadata["actual"]], [3, 1])
        self.assertEqual(StockMovement.objects.filter(appointment_id=visit).count(), 2)
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())

    def test_discard_requires_section_permission_and_the_exact_token(self):
        visit = self.book(self.preparation()).data["id"]
        token = str(self.get_preparation(visit).data["payment"]["token"])
        route = f"/api/appointments/{visit}/booking-preparation/discard/"
        self.api.force_authenticate(self.reader)
        self.assertEqual(self.api.post(route, {"token": token}, format="json").status_code, 403)
        self.api.force_authenticate(self.recipient)
        self.assertEqual(self.api.post(route, {"token": token}, format="json").status_code, 204)
        self.assertEqual(self.api.post(route, {"token": token}, format="json").status_code, 409)
        self.assertEqual(set(self.get_preparation(visit).data), {"materials"})
