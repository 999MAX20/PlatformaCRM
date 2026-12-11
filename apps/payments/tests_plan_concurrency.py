from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from decimal import Decimal
from queue import Queue
from threading import Barrier
from unittest.mock import patch
from uuid import uuid4

from django.db import connections
from django.test import TransactionTestCase, override_settings, skipUnlessDBFeature
from django.utils import timezone
from rest_framework.exceptions import APIException

from apps.activities.models import ActivityEvent
from apps.activities.taxonomy import ActivityEvents
from apps.businesses.models import Business, BusinessCapability
from apps.scheduling.models import Appointment
from .finance_activity_outbox import replay_payment_activity
from .tests_plan_payments import PlanPaymentTests
from .models import FinancialEvent, Payment, PlanAllocation
from .plan_balances import net_allocated, refundable, source_balance
from .services import record_payment


@skipUnlessDBFeature("has_select_for_update")
class PlanMoneyConcurrencyTests(TransactionTestCase):
    plan = PlanPaymentTests.plan
    command = PlanPaymentTests.command
    terms = PlanPaymentTests.terms
    receipt = PlanPaymentTests.receipt
    schedule = PlanPaymentTests.schedule
    complete = PlanPaymentTests.complete

    def setUp(self):
        PlanPaymentTests.setUpTestData.__func__(type(self))
        self.current = self.terms(self.plan(1), amount="100")
        self.source = self.receipt(self.current)
        self.visit = self.schedule(self.current, self.current.steps.get())

    def parallel(self, operations):
        barrier = Barrier(len(operations))
        def run(operation):
            connections.close_all()
            try:
                barrier.wait(timeout=20)
                try:
                    operation()
                    return 200
                except APIException as error:
                    return error.status_code
            finally:
                connections.close_all()
        with ThreadPoolExecutor(max_workers=len(operations)) as pool:
            futures = [pool.submit(run, operation) for operation in operations]
            return [future.result(timeout=60) for future in futures]

    def completion(self):
        self.complete(Appointment.objects.get(pk=self.visit.pk))

    def refund(self):
        record_payment(actor=self.owner, data={"business": self.business.pk, "original": self.source.pk,
            "amount": "100", "method": "cash", "occurred_at": timezone.now(),
            "reason": "Client requested refund", "submission_id": uuid4()})

    def test_complete_against_complete_allocates_once(self):
        self.assertEqual(sorted(self.parallel([self.completion, self.completion])), [200, 409])
        self.assertEqual(PlanAllocation.objects.count(), 1)
        self.assertEqual(net_allocated(PlanAllocation.objects.all()), Decimal(100))

    @override_settings(DENTAL_MEDICAL_RELEASE_ENABLED=True, DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_confirmed_overpayment_rejects_duplicate_evidence_under_concurrency(self):
        from rest_framework.test import APIClient
        from apps.medical.tests_patient_services import key
        from .models import PaymentRemainderReview
        from .tests_visit_calculations import VisitCalculationTests

        class Clinic:
            pass

        with override_settings(MEDICAL_DATA_KEYS={"test": key(7)}, MEDICAL_DATA_ACTIVE_KEY_ID="test",
                               MEDICAL_IDENTITY_INDEX_KEY=key(8)):
            VisitCalculationTests.setUpTestData.__func__(Clinic)
            clinic = Clinic
            clinic.business.financial_source_mode = "manual"
            clinic.business.save(update_fields=["financial_source_mode"])
            scope = {"business": clinic.business.pk, "appointment": clinic.appointment.pk}
            client = APIClient()
            client.force_authenticate(clinic.owner)
            response = client.post("/api/client-payments/visit-calculation/", scope | {
                "source_version": clinic.source.pk, "consent": True,
                "amounts": [{"procedure_id": pid, "amount": value}
                            for pid, value in zip(clinic.procedures, ("60000", "40000"))],
            }, format="json")
            self.assertEqual(response.status_code, 200, response.data)

            def capture():
                api = APIClient()
                api.force_authenticate(clinic.owner)
                result = api.post("/api/client-payments/received-payments/", scope | {
                    "submission_id": str(uuid4()), "occurred_at": timezone.now(), "confirmed_received": True,
                    "payments": [{"amount": "70000", "method": "cash", "reference": "Concurrency cash"},
                                 {"amount": "40000", "method": "card", "reference": "Concurrency card"}],
                }, format="json")
                return result.status_code, result.data

            with ThreadPoolExecutor(max_workers=2) as pool:
                barrier = Barrier(2)

                def run():
                    connections.close_all()
                    try:
                        barrier.wait(timeout=20)
                        return capture()
                    finally:
                        connections.close_all()

                outcomes = [pool.submit(run), pool.submit(run)]
                results = [outcome.result(timeout=30) for outcome in outcomes]
            self.assertEqual(sorted(status for status, _ in results), [201, 409], results)
            self.assertEqual(Payment.objects.filter(business=clinic.business).count(), 2)
            self.assertEqual(PaymentRemainderReview.objects.get(receipt__business=clinic.business).amount, Decimal(10000))
            self.assertEqual(client.get("/api/client-payments/visit-debt/", scope).data, {"remaining": "0.00"})

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True, GOOGLE_CALENDAR_ENABLED=False)
    def test_two_visit_completions_cannot_spend_more_than_the_shared_advance(self):
        self.business.business_type = Business.BusinessTypes.DENTISTRY
        self.business.save(update_fields=["business_type"])
        BusinessCapability.objects.update_or_create(business=self.business, module_key="medical_records",
            defaults={"is_enabled": False})
        plan = self.terms(self.plan(2), amount="100000.00")
        source = self.receipt(plan, amount="60000.00")
        for step in plan.steps.all():
            self.command(plan, "schedule", {"step_id": step.pk, "resource": self.specialist,
                "start_at": self.visit.start_at + timedelta(days=step.position),
                "expected_price": Decimal("100"), "expected_duration_minutes": 30})
        first, second = [step.appointment for step in plan.steps.select_related("appointment").all()]

        with patch("apps.scheduling.services.create_appointment_activity", side_effect=RuntimeError("Timeline unavailable")):
            with self.assertRaisesMessage(RuntimeError, "Timeline unavailable"):
                self.complete(first)
        first.refresh_from_db()
        self.assertNotEqual(first.status, Appointment.Statuses.COMPLETED)
        self.assertFalse(source.allocations.exists())
        self.assertFalse(FinancialEvent.objects.filter(allocation__receipt=source).exists())
        self.assertEqual(source_balance(plan, source), Decimal("60000.00"))

        self.assertEqual(self.parallel([lambda: self.complete(first), lambda: self.complete(second)]), [200, 200])
        self.assertEqual(set(Appointment.objects.filter(pk__in=(first.pk, second.pk)).values_list("status", flat=True)),
                         {Appointment.Statuses.COMPLETED})
        self.assertEqual(sorted(source.allocations.values_list("amount", flat=True)), [Decimal("10000"), Decimal("50000")])
        self.assertEqual(net_allocated(source.allocations.all()), Decimal("60000.00"))
        self.assertEqual(source_balance(plan, source), Decimal("0.00"))
        self.assertEqual(Payment.objects.get(plan=plan).pk, source.pk)
        facts = FinancialEvent.objects.filter(allocation__receipt=source, kind=FinancialEvent.Kinds.ALLOCATION)
        self.assertEqual(set(facts.values_list("allocation_id", flat=True)), set(source.allocations.values_list("pk", flat=True)))

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_two_refunds_of_seventy_thousand_cannot_overdraw_a_hundred_thousand(self):
        self.business.business_type = Business.BusinessTypes.DENTISTRY
        self.business.save(update_fields=["business_type"])
        plan = self.terms(self.plan(1), amount="100000.00")
        source = self.receipt(plan, amount="100000.00")

        def refund():
            record_payment(actor=self.owner, data={"business": self.business.pk, "original": source.pk,
                "amount": "70000.00", "method": "cash", "occurred_at": timezone.now(),
                "reason": "Synthetic refund", "submission_id": uuid4()})

        self.assertEqual(sorted(self.parallel([refund, refund])), [200, 400])
        source.refresh_from_db()
        self.assertEqual(source.refunded_amount, Decimal("70000.00"))
        self.assertEqual(refundable(source), Decimal("30000.00"))
        refund_payment = Payment.objects.get(original=source)
        refund_event = FinancialEvent.objects.get(payment__original=source)
        self.assertEqual((refund_payment.pk, refund_event.kind, refund_event.amount),
                         (refund_event.payment_id, FinancialEvent.Kinds.REFUND, Decimal("70000.00")))

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_parallel_outbox_replays_restore_one_payment_activity(self):
        self.business.business_type = Business.BusinessTypes.DENTISTRY
        self.business.save(update_fields=["business_type"])
        plan = self.terms(self.plan(1))
        payment = self.receipt(plan)
        fact = FinancialEvent.objects.get(payment=payment)
        activity = ActivityEvent.objects.filter(business=self.business, entity_type="Payment", entity_id=str(payment.pk))
        activity.delete()

        def replay():
            replay_payment_activity(business_id=self.business.pk, fact_id=fact.pk)

        self.assertEqual(self.parallel([replay, replay]), [200, 200])
        self.assertEqual(activity.count(), 1)
        self.assertEqual(FinancialEvent.objects.filter(payment=payment).count(), 1)
        self.assertEqual(Payment.objects.filter(plan=plan).count(), 1)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True, GOOGLE_CALENDAR_ENABLED=False)
    def test_parallel_plan_completion_replays_restore_one_activity_without_new_allocations(self):
        from apps.medical.tests_encounter_completion import EncounterCompletionTests
        from apps.medical.tests_patient_services import key
        from .plan_completion_outbox import replay_plan_completion_activity

        class Seed(EncounterCompletionTests):
            pass

        with override_settings(MEDICAL_DATA_KEYS={"test": key(7)}, MEDICAL_DATA_ACTIVE_KEY_ID="test",
                               MEDICAL_IDENTITY_INDEX_KEY=key(8)):
            Seed.setUpTestData()
            seed = Seed()
            seed.setUp()
            plan, _, receipt, _, _ = seed._complete_plan_after_prior_month_advance()
        charge = FinancialEvent.objects.get(business=seed.business, kind=FinancialEvent.Kinds.PLAN_CHARGE)
        timeline = ActivityEvent.objects.filter(business=seed.business,
            entity_type="Appointment", entity_id=str(seed.appointment.pk),
            event_type=ActivityEvents.APPOINTMENT_COMPLETED)
        timeline.get().delete()
        results = Queue()

        def replay():
            results.put(replay_plan_completion_activity(business_id=seed.business.pk, fact_id=charge.pk))

        self.assertEqual(self.parallel([replay, replay]), [200, 200])
        self.assertEqual({results.get_nowait(), results.get_nowait()}, {True, False})
        self.assertEqual(timeline.count(), 1)
        self.assertEqual(receipt.allocations.count(), 1)
        self.assertEqual(FinancialEvent.objects.filter(business=seed.business).count(), 3)
        self.assertEqual(Payment.objects.filter(plan=plan).count(), 1)

    def test_refund_against_complete_never_overspends(self):
        results = self.parallel([self.refund, self.completion])
        self.assertIn(results[0], [200, 400])
        self.assertEqual(results[1], 200)
        self.source.refresh_from_db()
        allocated = net_allocated(self.source.allocations.all())
        self.assertEqual(self.source.refunded_amount + allocated, Decimal(100))
        self.assertEqual(refundable(self.source), 0)

    def test_two_receipts_with_same_identity_record_once(self):
        self.current.refresh_from_db()
        data = {"business": self.business.pk, "client": self.customer.pk, "plan": self.current.pk,
            "expected_revision": self.current.revision, "amount": "50", "currency": "KZT",
            "method": "cash", "occurred_at": timezone.now(), "submission_id": uuid4()}
        self.assertEqual(self.parallel([lambda: record_payment(actor=self.owner, data=data)] * 2), [200, 200])
        self.assertEqual(Payment.objects.filter(submission_id=data["submission_id"]).count(), 1)

    def test_two_plan_attachments_never_reuse_the_same_legacy_receipt(self):
        from .plan_corrections import preview_correction
        from .models import PlanLegacyAttachment
        from apps.scheduling.plan_services import change_plan
        receipt, _ = record_payment(actor=self.owner, data={"business": self.business.pk,
            "client": self.customer.pk, "amount": "50", "currency": "KZT", "method": "cash",
            "occurred_at": timezone.now(), "submission_id": uuid4()})
        targets = [self.current, self.terms(self.plan(1), amount="100")]
        commands = []
        for target in targets:
            target.refresh_from_db()
            data = {"receipt": receipt.pk, "reason": "Owner verified", "consent": True}
            data["preview_hash"] = preview_correction(target, self.owner, "attach-legacy", data)["preview_hash"]
            commands.append(dict(plan=target, actor=self.owner, command="attach-legacy", data=data,
                expected_revision=target.revision, idempotency_key=str(uuid4())))
        results = self.parallel([lambda args=args: change_plan(**args) for args in commands])
        self.assertEqual(sorted(results), [200, 400])
        self.assertEqual(PlanLegacyAttachment.objects.filter(receipt=receipt).count(), 1)

    def test_annul_against_refund_preserves_receipt_balance(self):
        from .plan_corrections import preview_correction
        from .plan_balances import source_balance
        from .models import PlanCompletionCorrection
        from apps.scheduling.plan_services import change_plan
        self.completion()
        self.current.refresh_from_db()
        data = {"step_id": self.current.steps.get().pk, "reason": "Mistaken completion", "consent": True}
        data["preview_hash"] = preview_correction(self.current, self.owner, "annul-completion", data)["preview_hash"]
        args = dict(plan=self.current, actor=self.owner, command="annul-completion", data=data,
            expected_revision=self.current.revision, idempotency_key=str(uuid4()))
        results = self.parallel([lambda: change_plan(**args), self.refund])
        self.assertEqual(results[0], 200)
        self.assertIn(results[1], [200, 400])
        self.source.refresh_from_db()
        self.assertEqual(net_allocated(self.source.allocations.all()), 0)
        self.assertEqual(self.source.refunded_amount + source_balance(self.current, self.source), 100)
        self.assertEqual(PlanCompletionCorrection.objects.count(), 1)

    def test_legacy_attachment_against_refund_preserves_full_remainder(self):
        from .plan_corrections import preview_correction
        from .plan_balances import source_balance
        from .models import PlanLegacyAttachment
        from apps.scheduling.plan_services import change_plan
        receipt, _ = record_payment(actor=self.owner, data={"business": self.business.pk,
            "client": self.customer.pk, "amount": "50", "currency": "KZT", "method": "cash",
            "occurred_at": timezone.now(), "submission_id": uuid4()})
        self.current.refresh_from_db()
        data = {"receipt": receipt.pk, "reason": "Owner verified", "consent": True}
        data["preview_hash"] = preview_correction(self.current, self.owner, "attach-legacy", data)["preview_hash"]
        args = dict(plan=self.current, actor=self.owner, command="attach-legacy", data=data,
            expected_revision=self.current.revision, idempotency_key=str(uuid4()))
        def refund():
            record_payment(actor=self.owner, data={"business": self.business.pk, "original": receipt.pk,
                "amount": "20", "method": "cash", "occurred_at": timezone.now(),
                "reason": "Client refund", "submission_id": uuid4()})
        results = self.parallel([lambda: change_plan(**args), refund])
        self.assertIn(results[0], [200, 409])
        self.assertEqual(results[1], 200)
        receipt.refresh_from_db()
        self.assertEqual(receipt.refunded_amount, 20)
        if results[0] == 200:
            self.assertEqual(source_balance(self.current, receipt), 30)
        else:
            self.assertFalse(PlanLegacyAttachment.objects.filter(receipt=receipt).exists())
