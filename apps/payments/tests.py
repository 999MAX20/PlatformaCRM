from datetime import UTC, datetime, timedelta
from decimal import Decimal
from io import BytesIO, StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import uuid4
from zoneinfo import ZoneInfo

from django.db import IntegrityError, transaction
from django.core.management import CommandError, call_command
from django.test import TestCase, override_settings
from django.utils import timezone
from pypdf import PdfReader
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.activities.models import ActivityEvent
from apps.branches.models import Branch, BranchAccess
from apps.businesses.models import Business, BusinessMember, Team, TeamMember
from apps.clients.models import Client
from apps.clients.services import merge_clients, merge_clients_dry_run
from apps.core.models import AuditLog
from apps.crm.models import Deal, Pipeline, PipelineStage
from apps.integrations.models import BusinessEvent, FINANCE_ACTIVITY_OUTBOX_SOURCE
from apps.scheduling.models import Appointment
from apps.services.models import Service
from .models import FinancialEvent, Payment


class PaymentFlowTests(TestCase):
    receipt_access = {"clients": {"view": "business"}, "payments": {"view": "business", "create": "business"}}

    def setUp(self):
        self.owner = User.objects.create_user(username="pay-owner", email="pay-owner@example.com", role="business_owner")
        self.other = User.objects.create_user(username="pay-other", email="pay-other@example.com", role="business_owner")
        self.business = Business.objects.create(owner=self.owner, name="Payments", slug="payments")
        self.foreign = Business.objects.create(owner=self.other, name="Other", slug="pay-other")
        self.client = Client.objects.create(business=self.business, full_name="Client")
        self.other_client = Client.objects.create(business=self.foreign, full_name="Secret client")
        self.manager = User.objects.create_user(username="pay-manager", email="pay-manager@example.com", role="business_manager")
        self.member = BusinessMember.objects.create(business=self.business, user=self.manager, role="manager",
            crm_access=self.receipt_access)
        self.api = APIClient()
        self.api.force_authenticate(self.owner)
        self.url = "/api/client-payments/"
        self.received_at = timezone.now() - timedelta(days=1)

    def payload(self, **overrides):
        return {"business": self.business.id, "client": self.client.id, "submission_id": str(uuid4()),
                "amount": "120.50", "currency": "KZT", "method": "cash", "note": "",
                "occurred_at": self.received_at.isoformat(), **overrides}

    def post(self, payload=None, **overrides):
        return self.api.post(self.url, payload or self.payload(**overrides), format="json")

    def receipt(self, **overrides):
        response = self.post(**overrides)
        self.assertEqual(response.status_code, 201, response.data)
        return Payment.objects.get(pk=response.data["id"])

    def refund(self, original, amount="20.00", **overrides):
        return {"business": self.business.id, "original": original.pk, "submission_id": str(uuid4()),
                "amount": amount, "occurred_at": timezone.now().isoformat(), "method": "cash",
                "reason": "Returned to client", **overrides}

    def test_receipt_journal_detail_provenance_and_audit(self):
        self.owner.full_name = "Payment recorder"
        self.owner.save(update_fields=["full_name"])
        item = self.receipt(source="one_c", kind="refund")
        self.assertEqual(item.source, "manual")
        self.assertEqual(item.kind, "receipt")
        self.assertEqual(item.created_by, self.owner)
        response = self.api.get(self.url, {"business": self.business.id, "client": self.client.id})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["count"], 1)
        row = response.data["results"][0]
        self.assertEqual(row["amount"], "120.50")
        self.assertEqual(row["actor_name"], "Payment recorder")
        self.assertTrue(row["can_refund"])
        self.assertNotIn("request_hash", row)
        self.assertEqual(self.api.get(f"{self.url}{item.pk}/", {"business": self.business.id}).status_code, 200)
        self.assertEqual(AuditLog.objects.filter(entity_type="Payment", entity_id=str(item.pk)).count(), 1)
        event = ActivityEvent.objects.get(event_type="client_payment_recorded", entity_id=str(item.pk))
        self.assertEqual(event.metadata, {"payment_id": item.pk})

    def test_partial_receipts_are_independent_records(self):
        self.receipt(amount="30.25")
        self.receipt(amount="90.25")
        self.assertEqual(list(Payment.objects.values_list("amount", flat=True)), [Decimal("90.25"), Decimal("30.25")])

    def test_payment_statement_uses_stored_payment_and_refund_without_fiscal_claims(self):
        self.business.name = "Учебная клиника <Север>"
        self.business.timezone = "Asia/Qyzylorda"
        self.business.save(update_fields=["name", "timezone"])
        self.client.full_name = "Учебный пациент"
        self.client.save(update_fields=["full_name"])
        original = self.receipt(occurred_at="2025-12-31T19:00:00Z", note="Private operation note",
                                fiscal_status="issued", fiscal_number="invented-provider-id")
        refund = self.post(self.refund(original, amount="20.25", reason="Private return reason"))
        self.assertEqual(refund.status_code, 201, refund.data)
        counts = (Payment.objects.count(), FinancialEvent.objects.count(), ActivityEvent.objects.count(), BusinessEvent.objects.count())
        originals = []
        for payment_id, language in ((original.pk, "ru"), (refund.data["id"], "ru"), (original.pk, "kk"), (original.pk, "en")):
            response = self.api.get(f"{self.url}{payment_id}/document/", {"business": self.business.pk, "language": language})
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response["Content-Type"], "application/pdf")
            self.assertEqual(response["Content-Disposition"], f'attachment; filename="payment-{payment_id}.pdf"')
            self.assertEqual(response["Cache-Control"], "private, no-store")
            reader = PdfReader(BytesIO(response.content))
            self.assertEqual(len(reader.pages), 1)
            originals.append(reader.pages[0].extract_text())
        receipt_text, refund_text, kazakh, english = originals
        for field in ("Учебная клиника <Север>", "Учебный пациент", "2026-01-01 00:00:00+05:00", "120.50 KZT",
                      f"Поступление #{original.pk}", "Фискальный статус не подтверждён"):
            self.assertIn(field, receipt_text)
        self.assertIn("20.25 KZT", refund_text)
        self.assertIn(f"Исходная оплата CRM: #{original.pk}", refund_text)
        self.assertIn("Фискалдық күй расталмаған", kazakh)
        self.assertIn("Fiscal status is unconfirmed", english)
        for text in originals:
            for value in ("invented-provider-id", "Private operation note", "Private return reason"):
                self.assertNotIn(value, text)
        self.assertEqual((Payment.objects.count(), FinancialEvent.objects.count(), ActivityEvent.objects.count(),
                          BusinessEvent.objects.count()), counts)
        self.assertEqual(AuditLog.objects.filter(business=self.business, actor=self.owner, action=AuditLog.Actions.DOWNLOAD,
                         metadata__document_type="payment_statement").count(), 4)

    def test_payment_statement_print_layouts_keep_the_same_transaction(self):
        original = self.receipt()
        path = f"{self.url}{original.pk}/document/"
        scope = {"business": self.business.pk, "language": "kk"}
        for layout in ("thermal", "duplicate"):
            response = self.api.get(path, scope | {"layout": layout})
            self.assertEqual(response.status_code, 200)
            pages = PdfReader(BytesIO(response.content)).pages
            self.assertEqual(len(pages), 1 if layout == "thermal" else 2)
            if layout == "thermal":
                self.assertAlmostEqual(float(pages[0].mediabox.width) / 72 * 25.4, 80, places=2)
            for page in pages:
                self.assertIn("120.50 KZT", page.extract_text())
                self.assertIn("Фискалдық күй расталмаған", page.extract_text())
        self.assertEqual(Payment.objects.count(), 1)
        self.assertEqual(self.api.get(path, scope | {"layout": "unknown"}).status_code, 400)
        self.api.force_authenticate(self.other)
        self.assertEqual(self.api.get(path, scope | {"layout": "thermal"}).status_code, 403)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_preliminary_receipt_uses_recorded_booking_price_and_writes_no_payment(self):
        from .financial_events import capture_booking_price

        self.business.business_type = "dentistry"
        self.business.financial_source_mode = "manual"
        self.business.save(update_fields=["business_type", "financial_source_mode"])
        branch = Branch.objects.create(business=self.business, name="Clinic")
        service = Service.objects.create(business=self.business, name="Review", price_from=12000)
        at = timezone.now()
        visit = Appointment.objects.create(business=self.business, client=self.client, branch=branch,
            service=service, booked_price=7500, start_at=at, end_at=at + timedelta(hours=1))
        path = f"{self.url}preliminary-receipt/"
        scope = {"business": self.business.pk, "appointment": visit.pk}
        self.assertEqual(self.api.get(path, scope).status_code, 404)
        capture_booking_price(visit)
        response = self.api.get(path, scope)
        self.assertEqual(response.status_code, 200, getattr(response, "data", None))
        page = PdfReader(BytesIO(response.content)).pages[0]
        self.assertAlmostEqual(float(page.mediabox.width) / 72 * 25.4, 80, places=2)
        self.assertIn("7 500.00 KZT", page.extract_text())
        self.assertIn("Оплату не подтверждает", " ".join(page.extract_text().split()))
        self.assertNotIn("12 000.00", page.extract_text())
        self.assertEqual(Payment.objects.count(), 0)
        self.assertEqual(FinancialEvent.objects.count(), 0)
        self.api.force_authenticate(self.other)
        self.assertEqual(self.api.get(path, scope).status_code, 403)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_reconciliation_limits_patient_and_does_not_claim_legacy_balances(self):
        self.business.business_type = "dentistry"
        self.business.financial_source_mode = "manual"
        self.business.save(update_fields=["business_type", "financial_source_mode"])
        today = timezone.localdate(timezone=ZoneInfo(self.business.timezone))
        original = self.receipt(occurred_at=timezone.now().isoformat())
        path = f"{self.url}patient-reconciliation/"
        scope = {"business": self.business.pk, "client": self.client.pk, "start": today, "end": today}
        response = self.api.get(path, scope)
        self.assertEqual(response.status_code, 200, getattr(response, "data", None))
        text = PdfReader(BytesIO(response.content)).pages[0].extract_text()
        self.assertIn("Начальное сальдо: 0.00 KZT", text)
        self.assertIn("Конечное сальдо: -120.50 KZT", text)
        self.assertEqual(self.api.get(path, scope | {"client": self.other_client.pk}).status_code, 404)
        self.assertEqual(self.api.get(path, scope | {"end": today + timedelta(days=1)}).status_code, 400)
        Payment.objects.filter(pk=original.pk).update(source="one_c")
        incomplete = self.api.get(path, scope)
        self.assertEqual(incomplete.status_code, 200)
        text = PdfReader(BytesIO(incomplete.content)).pages[0].extract_text()
        self.assertIn("Полнота остатков не подтверждена.", text)
        self.assertNotIn("Конечное сальдо:", text)
        self.api.force_authenticate(self.manager)
        self.assertEqual(self.api.get(path, scope).status_code, 403)

    def test_payment_statement_rechecks_access_and_rejects_untrusted_sources(self):
        original = self.receipt()
        path = f"{self.url}{original.pk}/document/"
        scope = {"business": self.business.pk}
        self.assertEqual(self.api.get(path, scope | {"language": "zz"}).status_code, 400)
        self.api.force_authenticate(self.other)
        self.assertEqual(self.api.get(path, scope).status_code, 403)
        self.assertEqual(self.api.get(path, {"business": self.foreign.pk}).status_code, 404)
        self.api.force_authenticate(self.manager)
        self.assertEqual(self.api.get(path, scope).status_code, 403)
        self.member.crm_access = self.receipt_access | {"billing": {"view": "business"}}
        self.member.save(update_fields=["crm_access"])
        self.assertEqual(self.api.get(path, scope).status_code, 200)
        Payment.objects.filter(pk=original.pk).update(source="one_c")
        self.assertEqual(self.api.get(path, scope).status_code, 404)
        self.member.is_active = False
        self.member.save(update_fields=["is_active"])
        self.assertEqual(self.api.get(path, scope).status_code, 403)
        self.assertEqual(AuditLog.objects.filter(action=AuditLog.Actions.DOWNLOAD, entity_id=str(original.pk)).count(), 1)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_payment_statement_uses_recorded_branch_and_rechecks_refund_source(self):
        self.business.business_type = "dentistry"
        self.business.save(update_fields=["business_type"])
        north = Branch.objects.create(business=self.business, name="North")
        south = Branch.objects.create(business=self.business, name="South")
        visit = Appointment.objects.create(business=self.business, branch=north, client=self.client,
                                           start_at=self.received_at, end_at=self.received_at + timedelta(minutes=30))
        original = self.receipt(appointment=visit.pk)
        refund = self.post(self.refund(original))
        self.assertEqual(refund.status_code, 201, refund.data)
        Appointment.objects.filter(pk=visit.pk).update(branch=south)
        grant = BranchAccess.objects.create(member=self.member)
        grant.branches.add(north)
        self.member.crm_access = self.receipt_access | {"billing": {"view": "business"}}
        self.member.save(update_fields=["crm_access"])
        self.api.force_authenticate(self.manager)
        scope = {"business": self.business.pk}
        path = f'{self.url}{refund.data["id"]}/document/'
        response = self.api.get(path, scope)
        self.assertEqual(response.status_code, 200)
        self.assertIn("North", PdfReader(BytesIO(response.content)).pages[0].extract_text())
        FinancialEvent.objects.filter(payment=original).update(branch=south)
        self.assertEqual(self.api.get(path, scope).status_code, 404)
        FinancialEvent.objects.filter(payment=original).update(branch=north)
        grant.branches.set([south])
        self.assertEqual(self.api.get(path, scope).status_code, 404)
        self.assertEqual(self.api.get(f"{self.url}{original.pk}/document/", scope).status_code, 404)

    def test_journal_filters_method_exact_payment_and_business_dates(self):
        self.business.timezone = "Asia/Qyzylorda"
        self.business.save(update_fields=["timezone"])
        selected = self.receipt(amount="27.00", method="card", occurred_at="2025-12-31T19:00:00Z")
        self.receipt(method="cash", occurred_at="2026-01-01T18:59:59Z")
        self.receipt(method="card", occurred_at="2026-01-01T19:00:00Z")
        self.receipt(method="card", occurred_at="2025-12-31T18:59:59Z")
        filters = {"business": self.business.pk, "start": "2026-01-01", "end": "2026-01-01", "method": "card"}
        report = self.api.get(self.url, filters)
        self.assertEqual(report.status_code, 200, report.data)
        self.assertEqual([row["id"] for row in report.data["results"]], [selected.pk])
        direct = {"business": self.business.pk, "payment": selected.pk}
        self.assertEqual(self.api.get(self.url, direct).data["count"], 1)
        self.assertEqual(self.api.get(self.url, direct | {"method": "cash"}).data["count"], 0)
        self.assertEqual(self.api.get(self.url, filters | {"end": "2025-12-31"}).status_code, 400)
        self.assertEqual(self.api.get(self.url, filters | {"method": "card-netting"}).status_code, 400)
        self.api.force_authenticate(self.other)
        self.assertEqual(self.api.get(self.url, direct).status_code, 403)
        self.assertEqual(self.api.get(self.url, direct | {"business": self.foreign.pk}).data["count"], 0)

    def test_journal_client_filter_distinguishes_namesakes_and_keeps_payment_scope(self):
        same_name = Client.objects.create(business=self.business, full_name=self.client.full_name)
        cash = self.receipt(amount="21.00")
        card = self.receipt(amount="31.00", method="card")
        other_card = self.receipt(client=same_name.pk, amount="41.00", method="card")
        day = self.received_at.astimezone(ZoneInfo(self.business.timezone)).date().isoformat()
        filters = {"business": self.business.pk, "start": day, "end": day, "method": "card"}

        def payment_ids(**params):
            response = self.api.get(self.url, filters | params)
            self.assertEqual(response.status_code, 200, response.data)
            return {row["id"] for row in response.data["results"]}

        self.assertEqual(payment_ids(client=self.client.pk), {card.pk})
        self.assertEqual(payment_ids(client=same_name.pk), {other_card.pk})
        self.assertEqual(payment_ids(), {card.pk, other_card.pk})
        self.assertEqual(payment_ids(client=self.client.pk, method="cash"), {cash.pk})
        self.assertFalse(payment_ids(client=self.other_client.pk))
        self.assertFalse(payment_ids(client=same_name.pk, payment=card.pk))

    def test_appointment_journal_totals_before_pagination_and_access_scope(self):
        service = Service.objects.create(business=self.business, name="Consultation", duration_minutes=30)
        appointment = Appointment.objects.create(business=self.business, client=self.client, service=service,
                                                 start_at=self.received_at, end_at=self.received_at + timedelta(minutes=30))
        original = self.receipt(appointment=appointment.pk, amount="25.25")
        self.receipt(appointment=appointment.pk, amount="0.75")
        self.receipt(amount="75.00")
        self.assertEqual(self.post(self.refund(original, "6.50")).status_code, 201)
        params = {"business": self.business.pk, "appointment": appointment.pk, "page_size": 1}
        response = self.api.get(self.url, params)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["count"], 3)
        self.assertEqual(len(response.data["results"]), 1)
        total, = response.data["totals"]
        self.assertEqual(total["currency"], "KZT")
        self.assertEqual(Decimal(total["received"]), Decimal("26.00"))
        self.assertEqual(Decimal(total["refunded"]), Decimal("6.50"))
        self.assertEqual(self.api.get(self.url, {**params, "appointment": "invalid"}).status_code, 400)
        self.api.force_authenticate(self.other)
        self.assertEqual(self.api.get(self.url, params).status_code, 403)
        foreign = self.api.get(self.url, {**params, "business": self.foreign.pk})
        self.assertEqual(foreign.status_code, 200)
        self.assertEqual(foreign.data["totals"], [])

    def test_same_command_is_durable_and_conflicting_payload_denied(self):
        payload = self.payload()
        first = self.post(payload)
        second = self.post(payload)
        self.assertEqual(first.status_code, 201)
        self.assertEqual(second.status_code, 200)
        self.assertEqual(first.data["id"], second.data["id"])
        self.assertEqual(self.post({**payload, "amount": "200.00"}).status_code, 409)
        self.assertEqual(Payment.objects.count(), 1)
        self.assertEqual(ActivityEvent.objects.filter(event_type="client_payment_recorded").count(), 1)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_dental_cash_facts_snapshot_local_day_and_reverse_original_once(self):
        self.business.business_type = Business.BusinessTypes.DENTISTRY
        self.business.timezone = "Asia/Qyzylorda"
        self.business.save(update_fields=["business_type", "timezone"])
        occurred_at = datetime(2025, 12, 31, 20, tzinfo=UTC)
        data = self.payload(occurred_at=occurred_at.isoformat(), note="Patient details")
        receipt = self.post(data)
        self.assertEqual(receipt.status_code, 201, receipt.data)
        self.assertEqual(self.post(data).status_code, 200)
        original = Payment.objects.get(pk=receipt.data["id"])
        self.business.timezone = "UTC"
        self.business.save(update_fields=["timezone"])
        refund = self.refund(original)
        self.assertEqual(self.post(refund).status_code, 201)
        self.assertEqual(self.post(refund).status_code, 200)
        receipt_event = FinancialEvent.objects.get(kind=FinancialEvent.Kinds.RECEIPT)
        refund_event = FinancialEvent.objects.get(kind=FinancialEvent.Kinds.REFUND)
        self.assertEqual(receipt_event.occurred_at, occurred_at)
        self.assertEqual(str(receipt_event.effective_date), "2026-01-01")
        self.assertEqual(receipt_event.business_timezone, "Asia/Qyzylorda")
        self.assertEqual(receipt_event.amount, Decimal("120.50"))
        self.assertEqual(receipt_event.actor, self.owner)
        self.assertEqual(refund_event.payment.original_id, receipt_event.payment_id)
        self.assertEqual(refund_event.amount, Decimal("20.00"))
        self.assertEqual(refund_event.business_timezone, "UTC")
        self.assertEqual(FinancialEvent.objects.count(), 2)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_payment_and_financial_fact_roll_back_together(self):
        self.business.business_type = Business.BusinessTypes.DENTISTRY
        self.business.save(update_fields=["business_type"])
        with patch("apps.payments.services.write_actor_audit_log", side_effect=RuntimeError("Audit unavailable")) as audit:
            self.assertEqual(self.post().status_code, 500)
        audit.assert_called_once()
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_timeline_failure_rolls_back_receipt_and_refund_and_same_command_recovers(self):
        self.business.business_type = Business.BusinessTypes.DENTISTRY
        self.business.save(update_fields=["business_type"])
        receipt_data = self.payload()
        with patch("apps.payments.services.create_activity_event", side_effect=RuntimeError("Timeline unavailable")):
            self.assertEqual(self.post(receipt_data).status_code, 500)
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())
        self.assertFalse(AuditLog.objects.filter(entity_type="Payment").exists())
        deliveries = BusinessEvent.all_events.filter(business=self.business, source=FINANCE_ACTIVITY_OUTBOX_SOURCE)
        self.assertFalse(deliveries.exists())

        created = self.post(receipt_data)
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(self.post(receipt_data).status_code, 200)
        receipt = Payment.objects.get(pk=created.data["id"])
        refund_data = self.refund(receipt)
        with patch("apps.payments.services.create_activity_event", side_effect=RuntimeError("Timeline unavailable")):
            self.assertEqual(self.post(refund_data).status_code, 500)
        receipt.refresh_from_db()
        self.assertEqual(receipt.refunded_amount, Decimal("0.00"))
        self.assertFalse(Payment.objects.filter(original=receipt).exists())
        self.assertEqual(FinancialEvent.objects.count(), 1)
        self.assertEqual(AuditLog.objects.filter(entity_type="Payment").count(), 1)
        self.assertFalse(ActivityEvent.objects.filter(event_type="client_payment_refunded").exists())
        self.assertEqual(deliveries.count(), 1)

        refunded = self.post(refund_data)
        self.assertEqual(refunded.status_code, 201, refunded.data)
        repeated = self.post(refund_data)
        self.assertEqual(repeated.status_code, 200)
        self.assertEqual(refunded.data["id"], repeated.data["id"])
        self.assertEqual(Payment.objects.count(), 2)
        self.assertEqual(FinancialEvent.objects.count(), 2)
        self.assertEqual(AuditLog.objects.filter(entity_type="Payment").count(), 2)
        self.assertEqual(ActivityEvent.objects.filter(event_type="client_payment_recorded").count(), 1)
        self.assertEqual(ActivityEvent.objects.filter(event_type="client_payment_refunded").count(), 1)
        self.assertEqual(deliveries.filter(status=BusinessEvent.Statuses.PROCESSED).count(), 2)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_outbox_write_failure_rolls_back_ledger_and_same_payment_recovers(self):
        self.business.business_type = Business.BusinessTypes.DENTISTRY
        self.business.save(update_fields=["business_type"])
        data = self.payload()
        with patch("apps.payments.services.enqueue_payment_activity", side_effect=RuntimeError("Outbox unavailable")) as enqueue:
            self.assertEqual(self.post(data).status_code, 500)
        enqueue.assert_called_once()
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())
        self.assertFalse(ActivityEvent.objects.filter(entity_type="Payment").exists())
        response = self.post(data)
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(self.post(data).status_code, 200)
        self.assertEqual(FinancialEvent.objects.count(), 1)
        self.assertEqual(ActivityEvent.objects.filter(entity_type="Payment").count(), 1)
        self.assertEqual(BusinessEvent.all_events.filter(source=FINANCE_ACTIVITY_OUTBOX_SOURCE).count(), 1)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_internal_outbox_restores_only_the_scoped_payment_activity_once(self):
        self.business.business_type = Business.BusinessTypes.DENTISTRY
        self.business.save(update_fields=["business_type"])
        receipt = self.receipt(note="Synthetic private payment note")
        refunded = self.post(self.refund(receipt))
        self.assertEqual(refunded.status_code, 201, refunded.data)
        facts = FinancialEvent.objects.order_by("pk")
        delivery_rows = BusinessEvent.all_events.filter(business=self.business, source=FINANCE_ACTIVITY_OUTBOX_SOURCE)
        self.assertEqual(delivery_rows.count(), 2)
        self.assertEqual([event.payload_json for event in delivery_rows], [{}, {}])
        self.assertFalse(BusinessEvent.objects.filter(business=self.business).exists())
        hidden = self.api.get("/api/business-events/", {"source": FINANCE_ACTIVITY_OUTBOX_SOURCE})
        self.assertEqual(hidden.status_code, 200, hidden.data)
        self.assertFalse(hidden.data["results"])
        for event in delivery_rows:
            self.assertEqual(self.api.get(f"/api/business-events/{event.pk}/").status_code, 404)
        audit_count = AuditLog.objects.filter(entity_type="Payment").count()

        for fact in facts:
            with self.subTest(kind=fact.kind):
                activity = ActivityEvent.objects.get(entity_type="Payment", entity_id=str(fact.payment_id))
                existing = delivery_rows.get(external_id=str(fact.pk))
                activity.delete()
                with self.assertRaisesMessage(CommandError, "No matching committed payment activity"):
                    call_command("replay_dental_payment_activity", business_id=self.foreign.pk, fact_id=fact.pk)
                self.assertFalse(ActivityEvent.objects.filter(entity_type="Payment", entity_id=str(fact.payment_id)).exists())
                output = StringIO()
                for _ in range(2):
                    call_command("replay_dental_payment_activity", business_id=self.business.pk, fact_id=fact.pk, stdout=output)
                self.assertEqual(output.getvalue().splitlines(), ["Timeline entry restored.", "Timeline entry already exists."])
                restored = ActivityEvent.objects.get(entity_type="Payment", entity_id=str(fact.payment_id))
                self.assertEqual((restored.client_id, restored.actor_id, restored.event_type),
                                 (self.client.pk, self.owner.pk, activity.event_type))
                self.assertEqual(restored.metadata, {"payment_id": fact.payment_id})
                self.assertEqual(restored.created_at, activity.created_at)
                self.assertEqual(restored.created_at, existing.processed_at)
        self.assertEqual(Payment.objects.count(), 2)
        self.assertEqual(facts.count(), 2)
        self.assertEqual(delivery_rows.count(), 2)
        self.assertEqual(AuditLog.objects.filter(entity_type="Payment").count(), audit_count)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_other_currency_and_foreign_tenant_do_not_publish_new_dental_facts(self):
        self.business.business_type = Business.BusinessTypes.DENTISTRY
        self.business.currency = "USD"
        self.business.save(update_fields=["business_type", "currency"])
        self.receipt(currency="USD")
        self.api.force_authenticate(self.other)
        self.assertEqual(self.post(currency="USD").status_code, 403)
        self.assertFalse(FinancialEvent.objects.exists())

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=False)
    def test_disabled_projection_preserves_manual_dental_receipts(self):
        self.business.business_type = Business.BusinessTypes.DENTISTRY
        self.business.save(update_fields=["business_type"])
        self.receipt()
        self.assertFalse(FinancialEvent.objects.exists())

    def test_history_trial_detects_missing_conflicting_and_matching_facts_without_importing(self):
        self.business.business_type = Business.BusinessTypes.DENTISTRY
        self.business.timezone = "Asia/Qyzylorda"
        self.business.save(update_fields=["business_type", "timezone"])
        included = datetime(2025, 12, 31, 19, tzinfo=UTC).isoformat()
        next_day = datetime(2026, 1, 1, 19, tzinfo=UTC).isoformat()
        branch = Branch.objects.create(business=self.business, name="Historical branch")
        visit = Appointment.objects.create(business=self.business, client=self.client, branch=branch,
            start_at=self.received_at, end_at=self.received_at + timedelta(minutes=30))
        with override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=False):
            missing = self.receipt(occurred_at=included, amount="10.00", appointment=visit.pk)
        with override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True):
            self.receipt(occurred_at=included, amount="15.00")
            conflict = self.receipt(occurred_at=included, amount="25.00")
            self.receipt(occurred_at=next_day, amount="300.00")
        FinancialEvent.objects.filter(payment=conflict).update(amount=Decimal("26.00"))
        with override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=False):
            self.business.currency = "USD"
            self.business.save(update_fields=["currency"])
            self.receipt(occurred_at=included, amount="100.00", currency="USD")
        self.api.force_authenticate(self.other)
        foreign = self.receipt(business=self.foreign.pk, client=self.other_client.pk, occurred_at=included, amount="900.00")
        out = StringIO()
        call_command("reconcile_dental_finance", "--business-id", str(self.business.pk), "--start-date", "2026-01-01",
                     "--end-date-exclusive", "2026-01-02", stdout=out)
        result = json.loads(out.getvalue())
        self.assertEqual(result["other_currency_payments"], 1)
        self.assertEqual(result["receipts"], {"source_count": 3, "source_amount": "50.00", "matched_count": 1,
            "matched_amount": "15.00", "conflicting_count": 1, "missing_count": 1})
        self.assertEqual([(row["branch"], row["source_amount"]) for row in result["by_branch"]["receipts"]],
                         [(branch.pk, "10.00"), (None, "40.00")])
        self.assertEqual(result["issue_sample"]["receipts"], [
            {"id": missing.pk, "issue": "missing"}, {"id": conflict.pk, "issue": "conflict"},
        ])
        self.assertEqual(result["refunds"]["source_count"], 0)
        self.assertEqual(result["charges"]["source_count"], 0)
        self.assertNotIn("payment_sample", result)
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "sample.csv"
            path.write_text("reference,crm_payment_id,operation_date,kind,amount,currency\n"
                f"sample_orig,{missing.pk},2026-01-01,receipt,10.00,KZT\n"
                f"sample_bad_amount,{conflict.pk},2026-01-01,receipt,24.50,KZT\n"
                f"sample_external,{foreign.pk},2026-01-01,receipt,900.00,KZT\n", encoding="utf-8-sig")
            args = ("--business-id", str(self.business.pk), "--start-date", "2026-01-01",
                    "--end-date-exclusive", "2026-01-02", "--payment-sample", str(path))
            out = StringIO()
            call_command("reconcile_dental_finance", *args, stdout=out)
            sample = json.loads(out.getvalue())["payment_sample"]
            self.assertEqual(sample["matched_count"], 1)
            self.assertEqual(sample["matched_receipts_kzt"], "10.00")
            self.assertEqual(sample["matched_refunds_kzt"], "0.00")
            self.assertEqual(sample["issue_counts"], {"amount_mismatch": 1, "payment_unavailable": 1})
            self.assertEqual(sample["issue_sample"], [
                {"line": 3, "issue": "amount_mismatch"}, {"line": 4, "issue": "payment_unavailable"},
            ])
            self.assertNotIn("sample_external", out.getvalue())
            with path.open("a", encoding="utf-8") as source:
                source.write(f"other_reference,{missing.pk},2026-01-01,receipt,10.00,KZT\n")
            out = StringIO()
            call_command("reconcile_dental_finance", *args, "--issue-limit", "1", stdout=out)
            sample = json.loads(out.getvalue())["payment_sample"]
            self.assertEqual(sample["matched_count"], 0)
            self.assertEqual(sample["issue_counts"]["duplicate"], 2)
            self.assertEqual(sample["issue_sample"], [{"line": 2, "issue": "duplicate"}])
            path.write_text("reference,unexpected_column\nprivate_contact,1\n", encoding="utf-8")
            with self.assertRaisesMessage(CommandError, "header differs"):
                call_command("reconcile_dental_finance", *args, stdout=StringIO())
        self.assertEqual(Payment.objects.count(), 6)
        self.assertEqual(FinancialEvent.objects.count(), 3)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_internal_reconciliation_filters_sources_and_exports_only_current_rows(self):
        self.business.business_type = Business.BusinessTypes.DENTISTRY
        self.business.financial_source_mode = "manual"
        self.business.save(update_fields=["business_type", "financial_source_mode"])
        branch = Branch.objects.create(business=self.business, name="=Historical branch")
        outside = Branch.objects.create(business=self.foreign, name="Foreign branch")
        visit = Appointment.objects.create(business=self.business, client=self.client, branch=branch,
            start_at=self.received_at, end_at=self.received_at + timedelta(minutes=30))
        with override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=False):
            missing = self.receipt(amount="10.00", appointment=visit.pk)
        conflict = self.receipt(amount="12.00", appointment=visit.pk)
        event = FinancialEvent.objects.get(payment=conflict)
        FinancialEvent.objects.filter(pk=event.pk).update(amount=Decimal("9.00"))
        self.receipt(amount="15.00")
        day = timezone.localtime(self.received_at, ZoneInfo(self.business.timezone)).date().isoformat()
        url = "/api/analytics/reports/reconciliation/"
        params = {"business": self.business.pk, "start": day, "end": day}
        all_rows = self.api.get(url, params)
        self.assertEqual(all_rows.status_code, 200, all_rows.data)
        self.assertEqual(all_rows.data["sections"][0]["checked_count"], 3)
        params["branch"] = branch.pk
        report = self.api.get(url, params)
        self.assertEqual(report.status_code, 200, report.data)
        self.assertEqual(report["Cache-Control"], "private, no-store")
        self.assertEqual(report.data["sections"][0]["checked_count"], 2)
        self.assertEqual(report.data["issue_count"], 2)
        self.assertEqual([(row["source_id"], row["expected"], row["recorded"], row["difference"])
                          for row in report.data["rows"]],
                         [(missing.pk, "10.00", None, None), (conflict.pk, "12.00", "9.00", "-3.00")])
        self.assertEqual([row["payment_reference"] for row in report.data["rows"]], [
            {"client": self.client.pk, "payment": payment.pk, "original": None} for payment in (missing, conflict)
        ])
        self.assertNotIn("Foreign branch", str(report.data))
        self.assertNotIn("Secret client", str(report.data))
        self.assertEqual(self.api.get(url, params | {"branch": outside.pk}).status_code, 400)
        download = params | {"export_revision": report.data["revision"]}
        exported = self.api.get(url, download)
        self.assertEqual(exported.status_code, 200)
        self.assertIn(b"'=Historical branch", exported.content)
        self.assertIn(b",12.00,9.00,-3.00", exported.content)
        self.assertNotIn(b"payment_reference", exported.content)
        self.assertEqual(AuditLog.objects.filter(business=self.business, metadata__report="financial_reconciliation").count(), 1)
        filtered = self.api.get(url, download | {"issue": "missing"})
        self.assertEqual(filtered.status_code, 200)
        self.assertEqual(len(filtered.content.splitlines()), 2)
        self.assertIn(b",10.00,,", filtered.content)
        self.assertNotIn(b",12.00,9.00,-3.00", filtered.content)
        self.assertEqual(self.api.get(url, download | {"issue": "unknown"}).status_code, 400)
        self.api.force_authenticate(self.manager)
        self.assertEqual(self.api.get(url, download).status_code, 403)
        self.api.force_authenticate(self.other)
        self.assertEqual(self.api.get(url, params).status_code, 400)
        self.api.force_authenticate(self.owner)
        FinancialEvent.objects.filter(pk=event.pk).update(amount=Decimal("8.50"))
        self.assertEqual(self.api.get(url, download).status_code, 409)
        self.assertEqual(Payment.objects.count(), 3)
        self.assertEqual(FinancialEvent.objects.count(), 2)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True, EXPORT_SYNC_MAX_ROWS=1)
    def test_reconciliation_source_filters_totals_csv_and_scan_scope(self):
        self.business.business_type = Business.BusinessTypes.DENTISTRY
        self.business.financial_source_mode = "manual"
        self.business.save(update_fields=["business_type", "financial_source_mode"])
        branch = Branch.objects.create(business=self.business, name="Source-filter clinic")
        other_branch = Branch.objects.create(business=self.business, name="Source-filter empty clinic")
        visit = Appointment.objects.create(business=self.business, client=self.client, branch=branch,
            start_at=self.received_at, end_at=self.received_at + timedelta(minutes=30))
        with override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=False):
            receipt = self.receipt(amount="90.00", appointment=visit.pk)
            refund = Payment.objects.create(business=self.business, client=self.client, appointment=visit, original=receipt,
                kind=Payment.Kinds.REFUND, amount=Decimal("12.00"), method=Payment.Methods.CASH, currency="KZT",
                occurred_at=self.received_at, submission_id=uuid4(), request_hash="synthetic refund source")
        day = timezone.localtime(self.received_at, ZoneInfo(self.business.timezone)).date().isoformat()
        url = "/api/analytics/reports/reconciliation/"
        scope = {"business": self.business.pk, "branch": branch.pk, "start": day, "end": day}
        combined = self.api.get(url, scope).data
        self.assertEqual(combined["issue_count"], 2)
        self.assertEqual(self.api.get(url, scope | {"export_revision": combined["revision"]}).status_code, 409)
        selection = scope | {"source": "receipts"}
        with patch("apps.payments.history_reconciliation.check_recorded_charges", side_effect=AssertionError):
            result = self.api.get(url, selection)
        self.assertEqual(result.status_code, 200, result.data)
        self.assertEqual(result.data["sections"], [
            {"key": "receipts", "checked_count": 1, "matched_count": 0, "conflicting_count": 0, "missing_count": 1},
        ])
        self.assertEqual(result.data["rows"][0]["expected"], "90.00")
        download = selection | {"export_revision": result.data["revision"], "issue": "missing"}
        exported = self.api.get(url, download)
        self.assertEqual(exported.status_code, 200)
        self.assertEqual(len(exported.content.splitlines()), 2)
        self.assertIn(b",receipts,missing,", exported.content)
        self.assertNotIn(b",refunds,missing,", exported.content)
        refunds = self.api.get(url, scope | {"source": "refunds"}).data
        self.assertEqual((refunds["sections"][0]["key"], refunds["rows"][0]["expected"]), ("refunds", "12.00"))
        self.assertEqual(refunds["rows"][0]["payment_reference"],
                         {"client": self.client.pk, "payment": refund.pk, "original": receipt.pk})
        self.assertEqual(self.api.get(url, download | {"source": "refunds"}).status_code, 409)
        self.assertEqual(self.api.get(url, selection | {"branch": other_branch.pk}).data["issue_count"], 0)
        self.assertEqual(self.api.get(url, scope | {"source": "bank"}).status_code, 400)
        Payment.objects.filter(pk=refund.pk).update(amount=Decimal("10.00"))
        self.assertEqual(self.api.get(url, download).content, exported.content)
        Payment.objects.filter(pk=receipt.pk).update(amount=Decimal("91.00"))
        self.assertEqual(self.api.get(url, download).status_code, 409)
        self.api.force_authenticate(self.manager)
        self.assertEqual(self.api.get(url, download).status_code, 403)
        self.assertFalse(FinancialEvent.objects.exists())
        self.api.force_authenticate(self.owner)
        namesake = Client.objects.create(business=self.business, full_name=self.client.full_name)
        different_client_receipt = Payment.objects.create(business=self.business, client=namesake,
            kind=Payment.Kinds.RECEIPT, amount=Decimal("50.00"), method=Payment.Methods.CASH, currency="KZT",
            occurred_at=self.received_at, submission_id=uuid4(), request_hash="Synthetic unrelated receipt")
        Payment.objects.filter(pk=refund.pk).update(original=different_client_receipt)
        refreshed = self.api.get(url, scope | {"source": "refunds"})
        self.assertEqual(refreshed.status_code, 200, refreshed.data)
        self.assertEqual(refreshed.data["rows"][0]["payment_reference"],
                         {"client": self.client.pk, "payment": refund.pk, "original": None})

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True, EXPORT_SYNC_MAX_ROWS=60)
    def test_reconciliation_exports_details_beyond_first_sample_without_using_stale_revision(self):
        self.business.business_type = Business.BusinessTypes.DENTISTRY
        self.business.financial_source_mode = "manual"
        self.business.save(update_fields=["business_type", "financial_source_mode"])
        history = Payment.objects.bulk_create([
            Payment(business=self.business, client=self.client, kind=Payment.Kinds.RECEIPT,
                    amount=Decimal(index), currency="KZT", method=Payment.Methods.CASH, occurred_at=self.received_at,
                    submission_id=uuid4(), request_hash="synthetic history")
            for index in range(1, 52)
        ])
        day = timezone.localtime(self.received_at, ZoneInfo(self.business.timezone)).date().isoformat()
        url = "/api/analytics/reports/reconciliation/"
        scope = {"business": self.business.pk, "start": day, "end": day}
        report = self.api.get(url, scope)
        self.assertEqual(report.status_code, 200, report.data)
        self.assertEqual(report.data["issue_count"], 51)
        self.assertEqual(len(report.data["rows"]), 51)
        self.assertEqual(report.data["rows"][-1]["source_id"], history[-1].pk)
        selected = scope | {"export_revision": report.data["revision"], "issue": "missing"}
        exported = self.api.get(url, selected)
        self.assertEqual(exported.status_code, 200)
        self.assertEqual(len(exported.content.splitlines()), 52)
        self.assertIn(b",51.00,,", exported.content.splitlines()[-1])
        Payment.objects.filter(pk=history[-1].pk).update(amount=Decimal("59.00"))
        self.assertEqual(self.api.get(url, selected).status_code, 409)

        with override_settings(EXPORT_SYNC_MAX_ROWS=50):
            sample = self.api.get(url, scope).data
            self.assertEqual(sample["issue_count"], 51)
            self.assertEqual(len(sample["rows"]), 50)
            self.assertEqual(self.api.get(url, scope | {"export_revision": sample["revision"]}).status_code, 409)

    def mixed_payload(self):
        self.business.business_type = Business.BusinessTypes.DENTISTRY
        self.business.save(update_fields=["business_type"])
        visit = Appointment.objects.create(business=self.business, client=self.client, status="completed",
            start_at=self.received_at, end_at=self.received_at + timedelta(minutes=30))
        return {
            "business": self.business.pk, "client": self.client.pk, "appointment": visit.pk, "currency": "KZT",
            "submission_id": str(uuid4()), "occurred_at": self.received_at.isoformat(),
            "payments": [{"amount": "30.01", "method": "cash"}, {"amount": "40.02", "method": "card"}],
        }

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_mixed_dental_receipt_records_each_confirmed_tender_once(self):
        payload = self.mixed_payload()
        endpoint = f"{self.url}mixed-receipt/"
        saved = self.api.post(endpoint, payload, format="json")
        self.assertEqual(saved.status_code, 201, saved.data)
        replay = self.api.post(endpoint, payload, format="json")
        self.assertEqual(replay.status_code, 200, replay.data)
        self.assertEqual(replay.data, saved.data)
        changed = payload | {"payments": [payload["payments"][0], {"amount": "40.00", "method": "card"}]}
        self.assertEqual(self.api.post(endpoint, changed, format="json").status_code, 409)
        self.assertEqual(dict(Payment.objects.values_list("method", "amount")),
                         {"cash": Decimal("30.01"), "card": Decimal("40.02")})
        self.assertEqual(FinancialEvent.objects.filter(kind=FinancialEvent.Kinds.RECEIPT).count(), 2)
        journal = self.api.get(self.url, {"business": self.business.pk, "appointment": payload["appointment"]})
        self.assertEqual(Decimal(journal.data["totals"][0]["received"]), Decimal("70.03"))
        self.api.force_authenticate(self.other)
        self.assertEqual(self.api.post(endpoint, payload, format="json").status_code, 403)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_mixed_receipt_can_retry_after_a_failed_second_write(self):
        payload = self.mixed_payload()
        endpoint = f"{self.url}mixed-receipt/"
        failures = [None, RuntimeError("Audit unavailable")]
        with patch("apps.payments.services.write_actor_audit_log", side_effect=failures) as audit:
            self.assertEqual(self.api.post(endpoint, payload, format="json").status_code, 500)
        self.assertEqual(audit.call_count, 2)
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())
        self.assertEqual(self.api.post(endpoint, payload, format="json").status_code, 201)
        self.assertEqual(Payment.objects.count(), 2)

    def test_refund_partial_full_retry_and_overrefund(self):
        original = self.receipt()
        payload = self.refund(original)
        self.assertEqual(self.post(payload).status_code, 201)
        self.assertEqual(self.post(payload).status_code, 200)
        self.assertEqual(self.post(self.refund(original, "101.00")).status_code, 400)
        self.assertEqual(self.post(self.refund(original, "100.50")).status_code, 201)
        self.assertEqual(self.post(self.refund(original, "0.01")).status_code, 400)
        original.refresh_from_db()
        self.assertEqual(original.refunded_amount, original.amount)
        self.assertEqual(original.refunds.count(), 2)

    def test_refund_invalid_reason_time_context_or_refund_of_refund(self):
        original = self.receipt()
        for changes in ({"reason": " "}, {"occurred_at": (self.received_at - timedelta(hours=1)).isoformat()}, {"client": self.client.pk}):
            with self.subTest(changes=changes):
                self.assertEqual(self.post(self.refund(original, **changes)).status_code, 400)
        response = self.post(self.refund(original))
        refund = Payment.objects.get(pk=response.data["id"])
        self.assertEqual(self.post(self.refund(refund)).status_code, 400)

    def test_explicit_receipt_access_excludes_refunds_and_revocation_denies_reads(self):
        self.api.force_authenticate(self.manager)
        original = self.receipt()
        self.assertEqual(self.post(self.refund(original)).status_code, 403)
        rows = self.api.get(self.url, {"business": self.business.id}).data["results"]
        self.assertFalse(rows[0]["can_refund"])
        self.member.crm_access = {"clients": {"view": "business"}}
        self.member.save(update_fields=["crm_access"])
        self.assertEqual(self.api.get(self.url, {"business": self.business.id}).status_code, 403)
        self.assertEqual(self.post().status_code, 403)
        self.assert_no_denied_payment_effect(original)

    def test_inactive_membership_denies_reads_writes_and_replay(self):
        self.api.force_authenticate(self.manager)
        payload = self.payload()
        response = self.post(payload)
        self.assertEqual(response.status_code, 201)
        original = Payment.objects.get(pk=response.data["id"])
        self.member.is_active = False
        self.member.save()
        self.assertEqual(self.post(payload).status_code, 403)
        self.assertEqual(self.api.get(self.url, {"business": self.business.id}).status_code, 403)
        self.assert_no_denied_payment_effect(original)

    def test_foreign_tenant_links_list_detail_refund_and_options_denied(self):
        own = self.receipt()
        self.assertEqual(self.post(client=self.other_client.pk).status_code, 404)
        self.assertEqual(self.post(business=self.foreign.pk, client=self.other_client.pk).status_code, 403)
        self.assertEqual(self.api.get(self.url, {"business": self.foreign.pk}).status_code, 403)
        self.api.force_authenticate(self.other)
        self.assertEqual(self.api.get(f"{self.url}{own.pk}/", {"business": self.foreign.pk}).status_code, 404)
        self.assertEqual(self.post(self.refund(own, business=self.foreign.pk)).status_code, 404)
        self.assertEqual(self.api.get(f"{self.url}link-options/", {"business": self.business.pk, "kind": "client"}).status_code, 403)
        self.assert_no_denied_payment_effect(own)

    def assert_no_denied_payment_effect(self, receipt):
        amount = receipt.amount
        receipt.refresh_from_db()
        self.assertEqual(receipt.amount, amount)
        self.assertEqual(receipt.refunded_amount, 0)
        self.assertEqual(list(Payment.objects.values_list("pk", flat=True)), [receipt.pk])
        self.assertEqual(list(ActivityEvent.objects.filter(entity_type="Payment")
                              .values_list("event_type", "entity_id")),
                         [("client_payment_recorded", str(receipt.pk))])
        self.assertEqual(list(AuditLog.objects.filter(entity_type="Payment", action=AuditLog.Actions.CREATE)
                              .values_list("entity_id", flat=True)), [str(receipt.pk)])

    def test_invalid_amount_currency_time_and_missing_submission(self):
        for changes in ({"amount": "0"}, {"amount": "-1"}, {"amount": "1.001"}, {"amount": "NaN"},
                        {"currency": "USD"}, {"submission_id": ""}, {"method": "fake"},
                        {"occurred_at": (timezone.now() + timedelta(days=1)).isoformat()}):
            with self.subTest(changes=changes):
                self.assertEqual(self.post(**changes).status_code, 400)
        self.assertEqual(Payment.objects.count(), 0)

    def make_deal(self, client=None):
        pipeline = Pipeline.objects.create(business=self.business, name="Sales")
        stage = PipelineStage.objects.create(business=self.business, pipeline=pipeline, name="New")
        return Deal.objects.create(business=self.business, client=client or self.client, pipeline=pipeline,
                                   stage=stage, title="Scoped deal", amount=500, owner=self.owner)

    def test_deal_link_preserves_lifecycle_and_rejects_wrong_client_currency(self):
        deal = self.make_deal()
        item = self.receipt(deal=deal.pk)
        self.assertEqual(item.deal_id, deal.pk)
        deal.refresh_from_db()
        self.assertEqual(deal.status, "open")
        self.assertIsNone(deal.won_at)
        other = Client.objects.create(business=self.business, full_name="Another")
        self.assertEqual(self.post(client=other.pk, deal=deal.pk).status_code, 404)
        deal.currency = "USD"
        deal.save()
        self.assertEqual(self.post(deal=deal.pk).status_code, 400)

    def test_appointment_link_and_both_links_rejected(self):
        service = Service.objects.create(business=self.business, name="Consultation", duration_minutes=30)
        appointment = Appointment.objects.create(business=self.business, client=self.client, service=service,
                                                 start_at=timezone.now(), end_at=timezone.now() + timedelta(minutes=30))
        item = self.receipt(appointment=appointment.pk)
        self.assertEqual(item.appointment_id, appointment.pk)
        self.assertEqual(self.post(appointment=appointment.pk, deal=self.make_deal().pk).status_code, 400)
        appointment.refresh_from_db()
        self.assertEqual(appointment.status, "created")

    def test_link_scope_rechecked_and_hidden_from_journal(self):
        deal = self.make_deal()
        item = self.receipt(deal=deal.pk)
        self.member.crm_access = self.receipt_access | {"deals": {"view": "own"}}
        self.member.save(update_fields=["crm_access"])
        self.api.force_authenticate(self.manager)
        self.assertEqual(self.post(deal=deal.pk).status_code, 404)
        row = self.api.get(f"{self.url}{item.pk}/", {"business": self.business.pk}).data
        self.assertIsNone(row["link"])

    def test_disabled_clients_capability_denies_payment_workflow(self):
        self.business.capabilities.update_or_create(module_key="clients", defaults={"is_enabled": False})
        self.assertEqual(self.post().status_code, 403)
        self.assertEqual(self.api.get(self.url, {"business": self.business.pk}).status_code, 403)

    def test_own_scope_only_sees_and_refunds_own_receipts(self):
        own = self.receipt()
        self.member.crm_access = self.receipt_access | {"payments": {
            action: "own" for action in ("view", "create", "manage", "refund")}}
        self.member.save(update_fields=["crm_access"])
        self.api.force_authenticate(self.manager)
        manager_receipt = self.receipt()
        rows = self.api.get(self.url, {"business": self.business.pk}).data
        self.assertEqual(rows["count"], 1)
        self.assertEqual(self.post(self.refund(own)).status_code, 404)
        self.assertEqual(self.post(self.refund(manager_receipt)).status_code, 201)

    def test_archive_merge_preserve_ledger_refunds_and_retry_identity(self):
        payload = self.payload()
        original = Payment.objects.get(pk=self.post(payload).data["id"])
        self.assertEqual(self.post(self.refund(original)).status_code, 201)
        target = Client.objects.create(business=self.business, full_name="Merge target")
        preview = merge_clients_dry_run(target_client=target, duplicate_client=self.client)
        self.assertEqual(preview["transferred"]["payments"], 2)
        merge_clients(target_client=target, duplicate_client=self.client, actor=self.owner)
        self.assertEqual(Payment.objects.filter(client=target).count(), 2)
        self.assertEqual(self.post(payload).status_code, 200)
        original.refresh_from_db()
        self.assertEqual(self.post(self.refund(original)).status_code, 201)
        target.is_archived = True
        target.save()
        self.assertEqual(self.post(client=target.pk).status_code, 404)
        self.assertEqual(self.api.get(self.url, {"business": self.business.pk, "client": target.pk}).data["count"], 3)

    def test_team_scope_excludes_other_recorders_and_explicit_denial_wins(self):
        self.receipt()
        self.member.crm_access = self.receipt_access | {"payments": {"view": "team"}}
        self.member.save(update_fields=["crm_access"])
        colleague = User.objects.create_user(username="pay-colleague", email="pay-colleague@example.com", password="test-pass")
        colleague_member = BusinessMember.objects.create(business=self.business, user=colleague, role="manager",
            crm_access=self.receipt_access)
        team = Team.objects.create(business=self.business, name="Reception")
        TeamMember.objects.create(team=team, member=self.member)
        TeamMember.objects.create(team=team, member=colleague_member)
        self.api.force_authenticate(colleague)
        receipt = self.receipt()
        self.api.force_authenticate(self.manager)
        data = self.api.get(self.url, {"business": self.business.pk}).data
        self.assertEqual([row["id"] for row in data["results"]], [receipt.pk])
        self.member.crm_access = {"clients": {"view": "business"}}
        self.member.save(update_fields=["crm_access"])
        self.assertEqual(self.api.get(self.url, {"business": self.business.pk}).status_code, 403)

    def test_payment_grant_does_not_bypass_client_scope(self):
        item = self.receipt()
        self.member.crm_access = self.receipt_access | {"clients": {"view": "own"}}
        self.member.save(update_fields=["crm_access"])
        self.api.force_authenticate(self.manager)
        self.assertEqual(self.api.get(self.url, {"business": self.business.pk}).data["count"], 0)
        self.assertEqual(self.api.get(f"{self.url}{item.pk}/", {"business": self.business.pk}).status_code, 404)
        self.assertEqual(self.post().status_code, 404)

    def test_payment_link_options_include_service_free_visit_with_current_permissions(self):
        visit = Appointment.objects.create(business=self.business, client=self.client,
            start_at=self.received_at, end_at=self.received_at + timedelta(minutes=30),
            booking_reason="Synthetic private reason")
        self.member.crm_access = self.receipt_access | {"appointments": {"view": "business"}}
        self.member.save(update_fields=["crm_access"])
        self.api.force_authenticate(self.manager)
        url = f"{self.url}link-options/"
        filters = {"business": self.business.pk, "kind": "appointment", "client": self.client.pk}
        for query in ("", f"№ {visit.pk}"):
            self.assertEqual(self.api.get(url, filters | {"q": query}).data["results"], [
                {"id": visit.pk, "label": f"№ {visit.pk}", "occurred_at": visit.start_at.isoformat()},
            ])
        self.member.crm_access = self.receipt_access
        self.member.save(update_fields=["crm_access"])
        self.assertEqual(self.api.get(url, filters).status_code, 403)

    def test_no_generic_edit_or_delete(self):
        item = self.receipt()
        for method in ("patch", "put", "delete"):
            self.assertEqual(getattr(self.api, method)(f"{self.url}{item.pk}/", {}, format="json").status_code, 405)

    def test_audit_failure_rolls_back_ledger(self):
        with patch("apps.payments.services.write_actor_audit_log", side_effect=RuntimeError("test failure")):
            self.assertEqual(self.post().status_code, 500)
        self.assertFalse(Payment.objects.exists())

    def test_pagination_filter_validation_and_options(self):
        for _ in range(21):
            self.receipt()
        first = self.api.get(self.url, {"business": self.business.pk}).data
        second = self.api.get(self.url, {"business": self.business.pk, "page": 2}).data
        self.assertEqual(first["count"], 21)
        self.assertEqual(len(first["results"]), 20)
        self.assertEqual(len(second["results"]), 1)
        self.assertFalse({row["id"] for row in first["results"]} & {row["id"] for row in second["results"]})
        response = self.api.get(self.url, {"business": self.business.pk, "q": "missing"})
        self.assertEqual(response.data["count"], 0)
        for params in ({"client": "oops"}, {"kind": "invalid"}):
            self.assertEqual(self.api.get(self.url, {"business": self.business.pk, **params}).status_code, 400)
        options = self.api.get(f"{self.url}link-options/", {"business": self.business.pk, "kind": "client"})
        self.assertEqual(options.status_code, 200)
        self.assertEqual([row["id"] for row in options.data["results"]], [self.client.pk])

    def test_database_prevents_negative_amount_and_duplicate_submission(self):
        item = self.receipt()
        with self.assertRaises(IntegrityError), transaction.atomic():
            Payment.objects.filter(pk=item.pk).update(amount=-1)
        with self.assertRaises(IntegrityError), transaction.atomic():
            Payment.objects.filter(pk=item.pk).update(refunded_amount=Decimal("121"))
        with self.assertRaises(IntegrityError), transaction.atomic():
            item.pk = None
            item.save(force_insert=True)
