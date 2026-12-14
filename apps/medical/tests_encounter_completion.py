from contextlib import nullcontext
from datetime import datetime, time, timedelta
from decimal import Decimal
from unittest.mock import patch
from uuid import uuid4
from zoneinfo import ZoneInfo

from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, NotFound, ValidationError
from rest_framework.test import APIClient

from apps.medical.employee_test_data import import_employee_fixtures
from apps.activities.models import ActivityEvent
from apps.activities.taxonomy import ActivityEvents
from apps.branches.models import ScheduleDay, SpecialistBranch
from apps.businesses.models import Business, BusinessCapability, RolePermission
from apps.core.domain_errors import InvalidTransition
from apps.integrations.models import BusinessEvent, FINANCE_ACTIVITY_OUTBOX_SOURCE
from apps.payments.models import BookingPriceBasis, FinancialEvent, Payment, PlanTerms
from apps.payments.history_reconciliation import reconcile_dental_history
from apps.payments.kpi_preview import eligible_events
from apps.payments.plan_balances import composition, plan_money_projection
from apps.payments.plan_corrections import preview_correction
from apps.payments.services import record_payment
from apps.procurement import stock
from apps.procurement.stock_models import StockMovement
from apps.scheduling.models import Appointment, Resource, VisitPlan, VisitPlanStep
from apps.scheduling.plan_services import change_plan
from apps.scheduling.services import complete_appointment, handle_appointment_created
from . import tests_encounter_services as fixtures
from .audit import MedicalAuditUnavailable
from .encounter_completion import complete_primary_encounter, read_encounter_completion
from .encounter_content import CLINICAL_FIELDS, read_encounter_revision
from .encounter_services import open_primary_encounter, save_primary_encounter_draft
from .models import MedicalAuditEvent
from .tests_patient_services import key


@override_settings(MEDICAL_DATA_KEYS={"test": key(7)}, MEDICAL_DATA_ACTIVE_KEY_ID="test",
                   MEDICAL_IDENTITY_INDEX_KEY=key(8))
class EncounterCompletionTests(TestCase):
    setUpTestData = classmethod(fixtures.PrimaryEncounterDraftTests.setUpTestData.__func__)

    def setUp(self):
        fixtures.PrimaryEncounterDraftTests.setUp(self)
        self.saved, _ = save_primary_encounter_draft(actor=self.doctor, business_id=self.business.pk,
            patient_id=self.patient.pk, encounter_id=self.encounter_record.pk, expected_revision=1,
            content={field: "Synthetic clinical content" for field in CLINICAL_FIELDS}, idempotency_key="fill")

    def complete(self, **changes):
        return complete_primary_encounter(**(dict(actor=self.doctor, business_id=self.business.pk,
            patient_id=self.patient.pk, encounter_id=self.encounter_record.pk, expected_revision=2,
            expected_appointment_updated_at=self.appointment.updated_at, reason="Synthetic early completion",
            idempotency_key="complete") | changes))

    def unchanged(self):
        self.encounter_record.refresh_from_db()
        self.appointment.refresh_from_db()
        self.assertEqual((self.encounter_record.state, self.appointment.status), ("draft", "created"))
        self.assertFalse(MedicalAuditEvent.objects.filter(action="encounter_finalized").exists())

    def test_complete_preserves_content_and_revokes_appointment_only_access(self):
        Business.objects.filter(pk=self.business.pk).update(business_type=Business.BusinessTypes.DENTISTRY)
        api = APIClient()
        api.force_authenticate(self.owner)
        detail = f"/api/appointments/{self.appointment.pk}/"
        self.assertEqual(api.get(detail).data["visit_status"], "in_progress")
        before = read_encounter_revision(self.saved)
        version, replayed = self.complete()
        self.assertFalse(replayed)
        self.assertEqual(version.pk, self.saved.pk)
        self.encounter_record.refresh_from_db()
        self.appointment.refresh_from_db()
        self.assertEqual((self.encounter_record.state, self.appointment.status), ("finalized", "completed"))
        self.assertEqual(api.get(detail).data["visit_status"], "completed")
        self.assertEqual(read_encounter_revision(version), before)
        self.assertEqual(MedicalAuditEvent.objects.filter(action="encounter_finalized").count(), 1)
        with self.assertRaises(PermissionDenied):
            read_encounter_completion(actor=self.doctor, business_id=self.business.pk,
                patient_id=self.patient.pk, encounter_id=self.encounter_record.pk)
        with self.assertRaises(PermissionDenied):
            self.complete()

    def test_removing_appointment_update_keeps_the_draft_but_stops_completion(self):
        self.member.refresh_from_db()
        self.member.crm_access["appointments"] = {"view": "own"}
        self.member.save(update_fields=["crm_access"])
        with self.assertRaises(PermissionDenied):
            read_encounter_completion(actor=self.doctor, business_id=self.business.pk,
                patient_id=self.patient.pk, encounter_id=self.encounter_record.pk)
        with self.assertRaises(PermissionDenied):
            self.complete()
        self.unchanged()
        self.member.crm_access["appointments"]["update"] = "own"
        self.member.save(update_fields=["crm_access"])
        self.assertFalse(self.complete()[1])

    def test_ordinary_calendar_completion_cannot_bypass_clinical_completion(self):
        with self.assertRaises(InvalidTransition):
            complete_appointment(appointment=self.appointment, actor=self.owner, reason="Synthetic")
        self.unchanged()

    @override_settings(DENTAL_MEDICAL_RELEASE_ENABLED=True, DENTAL_FINANCIAL_EVENTS_ENABLED=True,
                       GOOGLE_CALENDAR_ENABLED=False)
    def test_prepared_visit_requires_clinical_completion_and_stays_unpaid(self):
        for module in ("payments", "clinic_services"):
            BusinessCapability.objects.update_or_create(business=self.business, module_key=module,
                defaults={"is_enabled": True})
        RolePermission.objects.create(business_role=self.role, resource="medical_records",
                                      action="create", scope="own", is_allowed=True)
        import_employee_fixtures()
        zone = ZoneInfo(self.business.timezone)
        day = timezone.localdate(timezone=zone) + timedelta(days=2)
        start = datetime.combine(day, time(10), tzinfo=zone)
        room = Resource.objects.create(business=self.business, branch=self.first,
                                       name="Synthetic preparation room", resource_type="room")
        SpecialistBranch.objects.create(business=self.business, branch=self.first, resource=self.staff)
        ScheduleDay.objects.create(business=self.business, branch=self.first, date=day,
                                   intervals=[{"start": "09:00", "end": "18:00"}])
        ScheduleDay.objects.create(business=self.business, branch=self.first, resource=self.staff, date=day,
                                   intervals=[{"start": "09:00", "end": "18:00", "room": room.pk}])
        material = stock.add_material(actor=self.owner, business=self.business, branch=self.first,
            fields={"name": "Synthetic supply", "unit": "piece", "sku": "DF-01", "category": "", "barcode": ""}).resource

        api = APIClient()
        api.force_authenticate(self.owner)
        response = api.post("/api/appointments/create-record-with-preparation/", {
            "business": self.business.pk, "client": self.patient.client_id, "branch": self.first.pk,
            "resource": self.staff.pk, "booking_reason": "Synthetic preparation",
            "start_at": start.isoformat(),
            "calendar_booking": {"room": room.pk, "end_at": (start + timedelta(minutes=30)).isoformat()},
            "booking_preparation": {
                "payment": {"amount": "24000.00", "method": "cash", "note": ""},
                "materials": {"branch": self.first.pk, "lines": [{"material": material.pk, "quantity": "2"}]},
            },
        }, format="json", HTTP_IDEMPOTENCY_KEY="df-01-book")
        self.assertEqual(response.status_code, 201, response.data)
        visit = Appointment.objects.get(pk=response.data["id"])
        preparation_url = f"/api/appointments/{visit.pk}/booking-preparation/"
        preparation = api.get(preparation_url)
        self.assertEqual(preparation.status_code, 200, preparation.data)
        self.assertEqual(set(preparation.data), {"payment", "materials"})

        def assert_no_postings():
            self.assertFalse(Payment.objects.filter(business=self.business).exists())
            self.assertFalse(FinancialEvent.objects.filter(business=self.business).exists())
            self.assertFalse(StockMovement.objects.filter(material=material).exists())
            for basis in ("rendered", "allocated"):
                self.assertFalse(eligible_events(self.business, basis).exists())

        assert_no_postings()
        clinical_scope = {"actor": self.doctor, "business_id": self.business.pk, "patient_id": self.patient.pk}
        draft, _ = open_primary_encounter(**clinical_scope, record_id=self.record.pk,
            appointment_id=visit.pk, expected_patient_revision=self.patient.revision,
            expected_appointment_updated_at=visit.updated_at, idempotency_key="df-01-open")
        visit.refresh_from_db()
        bypass = api.post(f"/api/appointments/{visit.pk}/complete/", {
            "expected_updated_at": visit.updated_at.isoformat(), "reason": "Synthetic bypass",
        }, format="json")
        self.assertEqual(bypass.status_code, 409, bypass.data)
        self.assertEqual(bypass.data["errors"]["medical_encounter"], "clinical_completion_required")
        route = f"/api/medical/encounters/{draft.encounter_id}/complete/"
        command = {"business_id": self.business.pk, "patient_id": self.patient.pk,
                   "expected_appointment_updated_at": visit.updated_at.isoformat(), "reason": "Synthetic completion"}
        api.force_authenticate(self.doctor)
        incomplete = api.post(route, command | {"expected_revision": draft.revision},
                              format="json", HTTP_IDEMPOTENCY_KEY="df-01-incomplete")
        self.assertEqual(incomplete.status_code, 409, incomplete.data)
        self.assertIn("diagnosis", incomplete.data["errors"]["missing_fields"])
        visit.refresh_from_db()
        self.assertEqual(visit.status, "created")
        assert_no_postings()
        final, _ = save_primary_encounter_draft(**clinical_scope, encounter_id=draft.encounter_id,
            expected_revision=draft.revision, idempotency_key="df-01-fill",
            content={field: "Synthetic clinical content" for field in CLINICAL_FIELDS})
        completed = api.post(route, command | {"expected_revision": final.revision},
                             format="json", HTTP_IDEMPOTENCY_KEY="df-01-complete")
        self.assertEqual(completed.status_code, 200, completed.data)
        visit.refresh_from_db()
        self.assertEqual(visit.status, "completed")
        assert_no_postings()
        api.force_authenticate(self.owner)
        self.assertEqual(api.get(preparation_url).data, preparation.data)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_completed_exact_booked_service_recognizes_original_price(self):
        self.business.business_type = Business.BusinessTypes.DENTISTRY
        self.business.save(update_fields=["business_type"])
        self.appointment.booked_price = Decimal("94.25")
        self.appointment.save(update_fields=["booked_price"])
        handle_appointment_created(self.appointment)
        self.assertEqual(BookingPriceBasis.objects.get(appointment=self.appointment).amount, Decimal("94.25"))
        self.assertFalse(FinancialEvent.objects.exists())
        self.appointment.service.price_from = Decimal("150.00")
        self.appointment.service.save(update_fields=["price_from"])
        content = {field: "Synthetic content" for field in CLINICAL_FIELDS if field != "procedures"}
        content["procedure_items"] = [{"id": str(uuid4()), "service_id": self.appointment.service_id,
            "service_name": "Synthetic service", "teeth": [16], "description": "Private", "duration_minutes": 15}]
        save_primary_encounter_draft(actor=self.doctor, business_id=self.business.pk, patient_id=self.patient.pk,
            encounter_id=self.encounter_record.pk, expected_revision=2, content=content, idempotency_key="booked-completion")
        version, _ = self.complete(expected_revision=3)
        event = FinancialEvent.objects.get(kind=FinancialEvent.Kinds.BOOKED_CHARGE)
        self.assertEqual(event.amount, Decimal("94.25"))
        self.assertEqual(event.encounter_version_id, version.pk)
        self.assertEqual(event.currency, "KZT")
        self.assertFalse(Payment.objects.exists())
        scope = {"start_date": event.effective_date, "end_date": event.effective_date + timedelta(days=1)}
        checks = reconcile_dental_history(self.business, **scope)["recorded_charge_checks"]
        self.assertEqual(checks["totals"][FinancialEvent.Kinds.BOOKED_CHARGE]["matched_amount"], "94.25")
        self.assertEqual(checks["issue_sample"], [])
        FinancialEvent.objects.filter(pk=event.pk).update(amount=Decimal("99.25"))
        conflicting = reconcile_dental_history(self.business, **scope)["recorded_charge_checks"]
        self.assertEqual(conflicting["totals"][FinancialEvent.Kinds.BOOKED_CHARGE]["conflicting_count"], 1)
        self.assertEqual(conflicting["issue_sample"], [
            {"fact_id": event.pk, "kind": FinancialEvent.Kinds.BOOKED_CHARGE, "issue": "source_conflict"},
        ])
        booked = reconcile_dental_history(self.business, **scope, source=FinancialEvent.Kinds.BOOKED_CHARGE)
        self.assertEqual(list(booked["recorded_charge_checks"]["totals"]), [FinancialEvent.Kinds.BOOKED_CHARGE])
        self.assertEqual(booked["recorded_charge_checks"]["issue_sample"], conflicting["issue_sample"])
        plan_only = reconcile_dental_history(self.business, **scope, source=FinancialEvent.Kinds.PLAN_CHARGE, charge_limit=0)
        self.assertEqual(plan_only["recorded_charge_checks"]["issue_sample"], [])
        self.assertEqual(plan_only["recorded_charge_checks"]["totals"][FinancialEvent.Kinds.PLAN_CHARGE]["recorded_count"], 0)

    def _prepare_plan_after_prior_month_advance(
            self, *, total="100.00", advance="60.00", advance_at=None, zone="UTC"):
        self.business.business_type = Business.BusinessTypes.DENTISTRY
        self.business.timezone = zone
        self.business.financial_source_mode = "manual"
        self.business.save(update_fields=["business_type", "timezone", "financial_source_mode"])
        for module in ("clients", "appointments", "visit_plans", "plan_payments", "analytics"):
            BusinessCapability.objects.update_or_create(business=self.business, module_key=module,
                defaults={"is_enabled": True})
        plan = VisitPlan.objects.create(business=self.business, client_id=self.appointment.client_id,
            responsible_user=self.owner, created_by=self.owner)
        step = VisitPlanStep.objects.create(plan=plan, position=1, service=self.appointment.service,
            appointment=self.appointment, branch=self.appointment.branch)
        terms = PlanTerms.objects.create(plan=plan, revision=plan.revision, mode="package", currency="KZT",
            total=total, lines=[{"step": step.pk, "amount": total}], composition=composition(plan),
            actor=self.owner, consent=True, reason="Agreed plan")
        previous_month = advance_at or (timezone.now().replace(day=1) - timedelta(days=1))
        receipt_clock = patch("django.utils.timezone.now", return_value=advance_at) if advance_at else nullcontext()
        with receipt_clock:
            receipt, _ = record_payment(actor=self.owner, data={"business": self.business.pk,
                "client": plan.client_id, "plan": plan.pk, "expected_revision": plan.revision, "method": "cash",
                "amount": advance, "currency": "KZT", "occurred_at": previous_month, "submission_id": uuid4()})
        self.assertEqual(list(FinancialEvent.objects.values_list("kind", flat=True)), [FinancialEvent.Kinds.RECEIPT])
        return plan, terms, receipt, previous_month

    def _complete_plan_after_prior_month_advance(self, **options):
        plan, terms, receipt, previous_month = self._prepare_plan_after_prior_month_advance(**options)
        version, _ = self.complete()
        return plan, terms, receipt, previous_month, version

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_year_end_advance_is_cash_once_and_revenue_only_after_clinical_completion(self):
        from apps.analytics.accrual_register import build_accrual_register

        zone = ZoneInfo("Asia/Qyzylorda")
        year = timezone.localdate(timezone=zone).year
        december = datetime(year, 12, 31, 23, 45, tzinfo=zone)
        january = datetime(year + 1, 1, 15, 10, tzinfo=zone)
        self.appointment.start_at = january - timedelta(hours=1)
        self.appointment.end_at = january - timedelta(minutes=15)
        self.appointment.save(update_fields=["start_at", "end_at"])
        with patch("django.utils.timezone.now", return_value=january):
            _, _, receipt, _, version = self._complete_plan_after_prior_month_advance(
                total="100000.00", advance="60000.00", advance_at=december, zone=zone.key)
            with self.assertRaises(PermissionDenied):
                self.complete()
            self.assertEqual(Payment.objects.count(), 1)
            self.assertEqual(FinancialEvent.objects.count(), 3)
            charge = FinancialEvent.objects.get(kind=FinancialEvent.Kinds.PLAN_CHARGE)
            allocation = FinancialEvent.objects.get(kind=FinancialEvent.Kinds.ALLOCATION)
            self.assertEqual((charge.amount, charge.effective_date, charge.encounter_version_id),
                             (Decimal("100000.00"), january.date(), version.pk))
            self.assertEqual((allocation.amount, allocation.effective_date, allocation.allocation.receipt_id),
                             (Decimal("60000.00"), january.date(), receipt.pk))
            cash = FinancialEvent.objects.get(payment=receipt)
            self.assertEqual((cash.effective_date, cash.recorded_at), (december.date(), december))

            event_filters = {"source": FINANCE_ACTIVITY_OUTBOX_SOURCE, "event_type": ActivityEvents.APPOINTMENT_COMPLETED}
            envelope = BusinessEvent.all_events.get(business=self.business, **event_filters)
            self.assertFalse(BusinessEvent.objects.filter(**event_filters).exists())
            self.assertEqual(envelope.external_id, str(charge.pk))
            self.assertEqual(set(envelope.payload_json), {"from", "completed_at", "early_completion"})
            activity = ActivityEvent.objects.filter(business=self.business, client_id=self.appointment.client_id,
                entity_type="Appointment", entity_id=str(self.appointment.pk), event_type=envelope.event_type)
            old_activity = activity.get()
            old_activity.delete()
            ledger_ids = set(FinancialEvent.objects.values_list("pk", flat=True))
            allocation_ids = set(receipt.allocations.values_list("pk", flat=True))
            foreign = Business.objects.create(owner=self.owner, name="Foreign", slug="plan-completion-foreign")
            with self.assertRaises(CommandError):
                call_command("replay_dental_plan_completion", business_id=foreign.pk, fact_id=charge.pk)
            with self.assertRaises(CommandError):
                call_command("replay_dental_plan_completion", business_id=self.business.pk, fact_id=cash.pk)
            self.assertFalse(activity.exists())
            with patch("apps.payments.plan_completion_outbox.acknowledge_activity_delivery",
                       side_effect=RuntimeError("Synthetic projection delivery failure")):
                with self.assertRaises(RuntimeError):
                    call_command("replay_dental_plan_completion", business_id=self.business.pk, fact_id=charge.pk)
            self.assertFalse(activity.exists())
            Business.objects.filter(pk=self.business.pk).update(timezone="UTC")
            with patch("apps.scheduling.services.run_appointment_completed_automations") as automations:
                for _ in range(2):
                    call_command("replay_dental_plan_completion", business_id=self.business.pk, fact_id=charge.pk)
                automations.assert_not_called()
            Business.objects.filter(pk=self.business.pk).update(timezone=zone.key)
            restored = activity.get()
            self.assertEqual(restored.created_at, old_activity.created_at)
            self.assertEqual((restored.text, restored.actor_id), (old_activity.text, old_activity.actor_id))
            self.assertEqual(set(FinancialEvent.objects.values_list("pk", flat=True)), ledger_ids)
            self.assertEqual(set(receipt.allocations.values_list("pk", flat=True)), allocation_ids)
            self.assertEqual(Payment.objects.count(), 1)

            api = APIClient()
            api.force_authenticate(self.owner)
            timeline = api.get("/api/activity-events/", {
                "business": self.business.pk, "client": self.appointment.client_id,
                "entity_type": "Appointment", "entity_id": self.appointment.pk,
                "event_type": ActivityEvents.APPOINTMENT_COMPLETED,
            })
            self.assertEqual(timeline.status_code, 200, timeline.data)
            self.assertEqual([item["id"] for item in timeline.data["results"]], [restored.pk])
            for month, cash_total, accrued, count in (
                (december, "60000.00", None, 0), (january, "0.00", "100000.00", 1),
            ):
                day = month.date()
                scope = {"business": self.business.pk, "start": str(day.replace(day=1)), "end": str(day)}
                cashflow = api.get("/api/analytics/reports/cashflow/", scope)
                self.assertEqual(cashflow.status_code, 200, cashflow.data)
                self.assertEqual(cashflow.data["totals"]["net"], cash_total)
                pnl = api.get("/api/analytics/reports/profit-loss/", scope)
                self.assertEqual(pnl.status_code, 200, pnl.data)
                revenue = pnl.data["current"]["lines"]["recognized_net"]
                self.assertEqual((revenue["amount"], revenue["count"]), (accrued, count))
                accruals = build_accrual_register(self.business, day.replace(day=1), day)
                self.assertEqual((accruals["total"], len(accruals["rows"])), (accrued, count))
            old_advance = api.get("/api/analytics/reports/balances/advances/", {
                "business": self.business.pk, "as_of": str(december.date()), "branch": "unassigned",
            })
            self.assertEqual(old_advance.status_code, 200, old_advance.data)
            self.assertEqual(old_advance.data["total"], "60000.00")
            debt = api.get("/api/analytics/reports/balances/receivables/", {
                "business": self.business.pk, "as_of": str(january.date()), "branch": self.appointment.branch_id,
            })
            self.assertEqual(debt.status_code, 200, debt.data)
            self.assertEqual(debt.data["total"], "40000.00")

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_plan_completion_delivery_failure_rolls_back_the_visit_and_facts(self):
        _, _, receipt, _ = self._prepare_plan_after_prior_month_advance()
        with patch("apps.payments.plan_completion_outbox.acknowledge_activity_delivery",
                   side_effect=RuntimeError("Synthetic outbox unavailable")):
            with self.assertRaises(RuntimeError):
                self.complete()
        self.encounter_record.refresh_from_db()
        self.appointment.refresh_from_db()
        self.assertEqual(self.encounter_record.state, "draft")
        self.assertNotEqual(self.appointment.status, Appointment.Statuses.COMPLETED)
        self.assertFalse(receipt.allocations.exists())
        self.assertEqual(FinancialEvent.objects.count(), 1)
        envelopes = BusinessEvent.all_events.filter(business=self.business, source=FINANCE_ACTIVITY_OUTBOX_SOURCE,
            event_type=ActivityEvents.APPOINTMENT_COMPLETED)
        self.assertFalse(envelopes.exists())
        version, replayed = self.complete()
        self.assertFalse(replayed)
        self.assertEqual(envelopes.count(), 1)
        self.assertEqual(receipt.allocations.count(), 1)
        self.assertEqual(FinancialEvent.objects.get(kind=FinancialEvent.Kinds.PLAN_CHARGE).encounter_version_id, version.pk)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_plan_revenue_on_clinical_completion_with_separate_advance_and_allocation(self):
        plan, terms, receipt, previous_month, version = self._complete_plan_after_prior_month_advance()
        step = plan.steps.get()
        charge = FinancialEvent.objects.get(kind=FinancialEvent.Kinds.PLAN_CHARGE)
        allocated = FinancialEvent.objects.get(kind=FinancialEvent.Kinds.ALLOCATION)
        self.assertEqual(charge.amount, Decimal("100.00"))
        self.assertEqual(charge.encounter_version_id, version.pk)
        self.assertEqual(charge.plan_terms_id, terms.pk)
        self.assertEqual(charge.plan_step_id, step.pk)
        self.assertEqual(allocated.allocation.receipt_id, receipt.pk)
        self.assertEqual(allocated.amount, Decimal("60.00"))
        self.assertEqual(FinancialEvent.objects.get(payment=receipt).effective_date, previous_month.date())
        self.assertGreater(charge.effective_date, previous_month.date())
        self.assertEqual(allocated.effective_date, charge.effective_date)
        plan.refresh_from_db()
        self.assertEqual(Decimal(plan_money_projection(plan, self.owner)["remaining"]), Decimal("40.00"))
        self.assertEqual(Payment.objects.count(), 1)
        self.assertEqual(FinancialEvent.objects.count(), 3)
        api = APIClient()
        api.force_authenticate(self.owner)
        cash = FinancialEvent.objects.get(payment=receipt)
        # Represent a receipt recorded before the prior month closed.
        FinancialEvent.objects.filter(pk=cash.pk).update(recorded_at=previous_month)
        params = {"business": self.business.pk, "as_of": str(previous_month.date()), "branch": "unassigned"}
        advances_url = "/api/analytics/reports/balances/advances/"
        first = api.get(advances_url, params)
        self.assertEqual(first.status_code, 200, first.data)
        self.assertEqual(first.data["total"], "60.00")
        self.assertEqual(first.data["rows"][0]["posting_date"], str(previous_month.date()))
        current = api.get(advances_url, params | {"as_of": str(charge.effective_date)}).data
        self.assertEqual(current["total"], "0.00")
        self.assertEqual(current["rows"][0]["applied"], "60.00")
        self.assertEqual(current["rows"][0]["source_fact"], cash.pk)
        debt = api.get("/api/analytics/reports/balances/receivables/", {
            "business": self.business.pk, "as_of": str(charge.effective_date), "branch": self.appointment.branch_id,
        }).data
        self.assertEqual(debt["total"], "40.00")
        self.assertEqual(debt["rows"][0]["applied"], "60.00")
        self.assertEqual(api.get(advances_url, params).data, first.data)
        self.assertEqual(list(eligible_events(self.business, "allocated").values_list("pk", flat=True)), [allocated.pk])

        command = "annul-completion"
        details = {"step_id": step.pk, "reason": "Erroneous test completion", "consent": True}
        details["preview_hash"] = preview_correction(plan, self.owner, command, details)["preview_hash"]
        params = {"plan": plan, "actor": self.owner, "command": command, "expected_revision": plan.revision,
                  "idempotency_key": str(uuid4()), "data": details}
        change_plan(**params)
        change_plan(**params)
        charge_reversal = FinancialEvent.objects.get(kind=FinancialEvent.Kinds.PLAN_CHARGE_REVERSED)
        self.assertEqual(charge_reversal.reverses_charge_id, charge.pk)
        self.assertEqual(charge_reversal.amount, charge.amount)
        self.assertEqual(charge_reversal.service_ended_at, charge.service_ended_at)
        allocation_reversal = FinancialEvent.objects.get(kind=FinancialEvent.Kinds.ALLOCATION_REVERSED)
        self.assertEqual(allocation_reversal.allocation.reversal_of_id, allocated.allocation_id)
        self.assertEqual(allocation_reversal.amount, allocated.amount)
        self.assertEqual(Payment.objects.count(), 1)
        self.assertEqual(FinancialEvent.objects.count(), 5)
        self.assertFalse(eligible_events(self.business, "allocated").exists())
        from apps.analytics.accrual_register import build_accrual_register
        register = build_accrual_register(self.business, charge.effective_date, charge_reversal.effective_date)
        self.assertEqual(register["total"], "0.00")
        self.assertEqual([(row["amount"], row["visit_id"], row["reverses_fact_id"]) for row in register["rows"]],
                         [("-100.00", self.appointment.pk, charge.pk), ("100.00", self.appointment.pk, None)])
        reconciliation = reconcile_dental_history(self.business, start_date=charge.effective_date,
            end_date=charge.effective_date + timedelta(days=1))
        self.assertEqual(reconciliation["allocation_reversals"]["matched_amount"], "60.00")
        self.assertEqual(reconciliation["allocations"]["matched_amount"], "60.00")
        self.assertEqual(reconciliation["by_branch"]["allocations"][0]["branch"], self.appointment.branch_id)
        recorded = reconciliation["recorded_charge_checks"]
        self.assertEqual(recorded["totals"][FinancialEvent.Kinds.PLAN_CHARGE]["matched_amount"], "100.00")
        self.assertEqual(recorded["totals"][FinancialEvent.Kinds.PLAN_CHARGE_REVERSED]["matched_amount"], "100.00")
        self.assertEqual(recorded["issue_sample"], [])

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_refund_after_clinical_completion_preserves_accrual_stock_and_prior_advance(self):
        plan, _, receipt, previous_month, _ = self._complete_plan_after_prior_month_advance(
            total="100000.00", advance="60000.00")
        plan.refresh_from_db()
        charge = FinancialEvent.objects.get(kind=FinancialEvent.Kinds.PLAN_CHARGE)
        allocation = receipt.allocations.get()
        cash = FinancialEvent.objects.get(payment=receipt)
        FinancialEvent.objects.filter(pk=cash.pk).update(recorded_at=previous_month)

        scope = {"actor": self.owner, "business": self.business, "branch": self.appointment.branch}
        material = stock.add_material(**scope,
            fields={"name": "Synthetic material", "unit": "piece", "sku": "DF-05", "category": "", "barcode": ""}).resource
        incoming = stock.post_movements(**scope, kind=StockMovement.Kinds.RECEIPT,
            lines=[{"material": material.pk, "quantity": Decimal("3"), "revision": 0,
                    "receipt_details": {"lot_code": "DF-05", "unit_cost": Decimal("4.50")}}]).resource
        consumed = stock.post_movements(**scope, kind=StockMovement.Kinds.CONSUMPTION, appointment_id=self.appointment.pk,
            lines=[{"material": material.pk, "quantity": Decimal("2"), "revision": incoming.pk}]).resource
        movement_ids = list(StockMovement.objects.filter(material=material).order_by("pk").values_list("pk", flat=True))
        self.assertEqual(consumed.lot_allocations.get().quantity, Decimal("2"))

        api = APIClient()
        api.force_authenticate(self.owner)
        report_scope = {"business": self.business.pk}
        advances = "/api/analytics/reports/balances/advances/"
        old_scope = report_scope | {"as_of": str(previous_month.date()), "branch": "unassigned"}
        old_advance = api.get(advances, old_scope)
        self.assertEqual(old_advance.status_code, 200, old_advance.data)
        self.assertEqual(old_advance.data["total"], "60000.00")
        current = str(timezone.localdate(timezone=ZoneInfo(self.business.timezone)))
        current_period = report_scope | {"start": str(charge.effective_date), "end": current}
        pnl_url = "/api/analytics/reports/profit-loss/"
        pnl_before = api.get(pnl_url, current_period)
        self.assertEqual(pnl_before.status_code, 200, pnl_before.data)
        recognized_before = pnl_before.data["current"]["lines"]["recognized_net"]
        self.assertEqual((recognized_before["amount"], recognized_before["count"]), ("100000.00", 1))

        plan_url = f"/api/visit-plans/{plan.pk}/"
        payload = {"expected_revision": plan.revision, "allocation_id": allocation.pk, "amount": "10000.00"}
        preview = api.post(f"{plan_url}preview-allocated-refund/?business={self.business.pk}", payload, format="json")
        self.assertEqual(preview.status_code, 200, preview.data)
        self.assertEqual((preview.data["debt_before"], preview.data["debt_after"]), ("40000.00", "50000.00"))
        self.assertFalse(Payment.objects.filter(original=receipt).exists())
        url = f"{plan_url}commands/refund-allocation/?business={self.business.pk}"
        body = payload | {"preview_hash": preview.data["preview_hash"], "consent": True, "reason": "Synthetic refund"}
        key = str(uuid4())
        refund_response = api.post(url, body, format="json", HTTP_IDEMPOTENCY_KEY=key)
        self.assertEqual(refund_response.status_code, 200, refund_response.data)
        counts = (Payment.objects.count(), FinancialEvent.objects.count())
        self.assertEqual(api.post(url, body, format="json", HTTP_IDEMPOTENCY_KEY=key).status_code, 200)
        self.assertEqual((Payment.objects.count(), FinancialEvent.objects.count()), counts)
        refund = Payment.objects.get(original=receipt)
        self.assertEqual((refund.kind, refund.original_id, refund.amount), ("refund", receipt.pk, Decimal("10000.00")))

        debt_scope = report_scope | {"as_of": current, "branch": self.appointment.branch_id}
        debt = api.get("/api/analytics/reports/balances/receivables/", debt_scope)
        self.assertEqual(debt.status_code, 200, debt.data)
        self.assertEqual(debt.data["total"], "50000.00")
        self.assertEqual(debt.data["rows"][0]["applied"], "50000.00")
        self.assertEqual(api.get(advances, old_scope).data, old_advance.data)

        pnl_after = api.get(pnl_url, current_period)
        self.assertEqual(pnl_after.status_code, 200, pnl_after.data)
        self.assertEqual(pnl_after.data["current"]["lines"]["recognized_net"], recognized_before)
        self.assertFalse(FinancialEvent.objects.filter(reverses_charge=charge).exists())
        cashflow = api.get("/api/analytics/reports/cashflow/", current_period)
        self.assertEqual(cashflow.status_code, 200, cashflow.data)
        self.assertEqual([(row["payment"], row["kind"], row["amount"]) for row in cashflow.data["rows"]],
                         [(refund.pk, "refund", "10000.00")])
        journal = api.get("/api/analytics/reports/finance-journal/", current_period | {"kind": "accruals"})
        self.assertEqual(journal.status_code, 200, journal.data)
        self.assertEqual([(row["id"], row["amount"]) for row in journal.data["rows"]], [(charge.pk, "100000.00")])
        self.assertEqual(list(StockMovement.objects.filter(material=material).order_by("pk").values_list("pk", flat=True)),
                         movement_ids)
        self.assertEqual(consumed.lot_allocations.get().unit_cost, Decimal("4.50"))
        self.appointment.refresh_from_db()
        self.assertEqual(self.appointment.status, "completed")

    def test_structured_plan_and_non_applicable_treatment_allow_completion(self):
        actor_scope = dict(actor=self.doctor, business_id=self.business.pk,
            patient_id=self.patient.pk, encounter_id=self.encounter_record.pk)
        content = {field: "Synthetic content" for field in CLINICAL_FIELDS if field not in ("plan", "procedures")}
        content["not_applicable"] = {"procedures": "Consultation only"}
        content["plan_steps"] = [{"id": "ce21521d-150c-4ffd-95ef-d6ae503c5528", "description": " "}]
        save_primary_encounter_draft(**actor_scope, expected_revision=2, content=content, idempotency_key="empty-plan")
        self.assertIn("plan", read_encounter_completion(**actor_scope)["missing_fields"])
        content["plan_steps"][0]["description"] = "Synthetic follow-up"
        save_primary_encounter_draft(**actor_scope, expected_revision=3, content=content, idempotency_key="structured-plan")
        self.assertTrue(read_encounter_completion(**actor_scope)["ready"])
        version, _ = self.complete(expected_revision=4)
        self.assertEqual(version.revision, 4)

    def test_incomplete_sections_stale_version_and_missing_early_reason(self):
        for changes in ({"expected_revision": 1}, {"reason": ""}):
            with self.assertRaises((InvalidTransition, ValidationError)):
                self.complete(**changes)
            self.unchanged()
        save_primary_encounter_draft(actor=self.doctor, business_id=self.business.pk,
            patient_id=self.patient.pk, encounter_id=self.encounter_record.pk, expected_revision=2,
            content={"complaints": "Still saved"}, idempotency_key="incomplete")
        with self.assertRaises(InvalidTransition) as caught:
            self.complete(expected_revision=3)
        self.assertIn("diagnosis", caught.exception.errors["missing_fields"])
        self.unchanged()

    def test_role_branch_tenant_and_revoked_permission(self):
        other = Business.objects.create(owner=self.owner, name="Independent completion business")
        for changes in ({"actor": self.owner}, {"business_id": other.pk}):
            with self.assertRaises((PermissionDenied, NotFound)):
                self.complete(**changes)
        self.assignment.branches.clear()
        import_employee_fixtures()
        with self.assertRaises(PermissionDenied):
            self.complete()
        self.assignment.branches.add(self.first)
        RolePermission.objects.filter(business_role=self.role, resource="medical_records", action="update").update(is_allowed=False)
        import_employee_fixtures()
        with self.assertRaises(PermissionDenied):
            self.complete()
        self.unchanged()

    def test_audit_or_downstream_failure_rolls_back_both_states(self):
        for target, error in (("apps.medical.encounter_completion.write_patient_audit", MedicalAuditUnavailable()),
                              ("apps.scheduling.services.schedule_post_service_followup", RuntimeError("Synthetic failure"))):
            with patch(target, side_effect=error), self.assertRaises(type(error)):
                self.complete()
            self.unchanged()

    def test_private_http_readiness_and_completion(self):
        api = APIClient()
        api.force_authenticate(self.doctor)
        url = f"/api/medical/encounters/{self.encounter_record.pk}/"
        scope = {"business_id": self.business.pk, "patient_id": self.patient.pk}
        response = api.get(url + "completion/", scope)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertTrue(response.data["ready"])
        self.assertEqual(response["Cache-Control"], "no-store, private")
        response = api.post(url + "complete/", scope | {"expected_revision": 2,
            "expected_appointment_updated_at": self.appointment.updated_at.isoformat(), "reason": "Synthetic"},
            format="json", HTTP_IDEMPOTENCY_KEY="http-complete")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertNotIn("content", response.data)

    def test_http_denial_is_private_and_audited(self):
        api = APIClient()
        api.force_authenticate(self.owner)
        url = f"/api/medical/encounters/{self.encounter_record.pk}/"
        scope = {"business_id": self.business.pk, "patient_id": self.patient.pk}
        response = api.get(url + "completion/", scope)
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response["Cache-Control"], "no-store, private")
        response = api.post(url + "complete/", scope | {"expected_revision": 2,
            "expected_appointment_updated_at": self.appointment.updated_at.isoformat()},
            format="json", HTTP_IDEMPOTENCY_KEY="denied-complete")
        self.assertEqual(response.status_code, 403)
        self.assertEqual(MedicalAuditEvent.objects.filter(action="access_denied", actor=self.owner).count(), 2)
        self.unchanged()

    def test_medical_business_requires_an_encounter_before_calendar_completion(self):
        other = Appointment.objects.create(business=self.business, client=self.patient.client,
            service=self.appointment.service, resource=self.appointment.resource, branch=self.first,
            start_at=self.appointment.start_at, end_at=self.appointment.end_at)
        with self.assertRaises(InvalidTransition):
            complete_appointment(appointment=other, actor=self.owner, reason="Synthetic")
        other.refresh_from_db()
        self.assertEqual(other.status, "created")
