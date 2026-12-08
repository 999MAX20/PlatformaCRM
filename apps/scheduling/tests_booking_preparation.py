from datetime import datetime, time, timedelta
from uuid import uuid4

from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.branches.models import BranchAccess
from apps.businesses.models import BusinessMember, BusinessRole, RolePermission
from apps.medical.common_template_services import save_common_template_draft, submit_common_template
from apps.medical.models import MedicalDocument, MedicalRoleAssignment
from apps.medical.template_reviews import decide_template_review
from apps.medical.tests_patient_services import key
from apps.payments.models import Payment
from apps.procurement.stock_models import StockMaterial, StockMovement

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

    def book(self, preparation, key="prepare-training"):
        start = datetime.combine(self.day, time(10), tzinfo=ZONE)
        return self.api.post("/api/appointments/create-record-with-preparation/", {
            "business": self.business.pk, "client": self.north["patient"].pk, "branch": self.north["branch"].pk,
            "resource": self.north["doctor"].pk, "service": self.service.pk, "start_at": start.isoformat(),
            "calendar_booking": {"room": self.north["room"].pk, "end_at": (start + timedelta(minutes=30)).isoformat()},
            "booking_preparation": preparation,
        }, format="json", HTTP_IDEMPOTENCY_KEY=key)

    def preparation(self):
        return {
            "payment": {"amount": "24.00", "method": "card", "note": "Training cash desk"},
            "materials": {"branch": self.north["branch"].pk, "lines": [{"material": self.material.pk, "quantity": "2"}]},
        }

    def get_preparation(self, visit):
        return self.api.get(f"/api/appointments/{visit}/booking-preparation/")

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
