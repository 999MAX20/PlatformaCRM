from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from unittest import skipUnless
from django.db import close_old_connections, connection
from django.test import TransactionTestCase, override_settings
from apps.billing.tests_commerce import CommerceFixture, FakeCard
from apps.billing.application import apply_order
from apps.billing.card_payments import start_checkout, reconcile_attempt
from apps.billing.commerce import financial_state, subscription_revision
from apps.billing.models import BillingReceipt


@skipUnless(connection.vendor == "postgresql", "Real row locks require PostgreSQL")
@override_settings(BILLING_COMMERCE_ENABLED=True)
class CommerceConcurrencyTests(CommerceFixture,TransactionTestCase):
    def race(self, first, second):
        barrier=Barrier(2)
        def run(fn):
            close_old_connections()
            try:
                barrier.wait(timeout=10)
                return fn()
            finally:close_old_connections()
        with ThreadPoolExecutor(max_workers=2) as pool:
            futures=[pool.submit(run,fn) for fn in (first,second)]
            return [f.result(timeout=20) for f in futures]

    def test_two_confirmations_and_applications_once(self):
        order=self.order()
        def run():
            self.bank(order)
            return apply_order(self.business.pk,order.pk).application_status
        self.assertEqual(self.race(run,run),["applied","applied"])
        self.assertEqual(BillingReceipt.objects.count(),1)
        self.assertEqual(order.events.filter(kind="application_completed").count(),1)

    def test_duplicate_card_delivery_and_recovery_once(self):
        gateway=FakeCard();order=self.order()
        with override_settings(BILLING_CARD_ADAPTER=gateway):
            attempt=start_checkout(self.request,self.business.pk,order.pk);gateway.settle(attempt)
            def run():return reconcile_attempt(attempt.pk).application_status
            self.assertEqual(self.race(run,run),["applied","applied"])
        self.assertEqual(BillingReceipt.objects.count(),1)
        self.assertEqual(order.events.filter(kind="application_completed").count(),1)

    def test_bank_and_card_do_not_double_period(self):
        gateway = FakeCard()
        order = self.order()
        original_subscription = subscription_revision(self.sub)
        with override_settings(BILLING_CARD_ADAPTER=gateway):
            attempt = start_checkout(self.request, self.business.pk, order.pk)
            gateway.settle(attempt)

            def bank():
                self.bank(order)
                return apply_order(self.business.pk, order.pk).application_status

            self.race(bank, lambda: reconcile_attempt(attempt.pk).application_status)

        order.refresh_from_db()
        self.sub.refresh_from_db()
        self.assertCountEqual(
            BillingReceipt.objects.values_list("order_id", "source", "status", "amount", "currency"),
            [(order.pk, source, "confirmed", order.amount, order.currency) for source in ("bank", gateway.key)],
        )
        self.assertEqual(financial_state(order), "multiple_payments")
        completed = order.events.filter(kind="application_completed")
        if order.applied_at is not None:
            self.assertEqual(order.application_status, "applied")
            self.assertEqual(order.application_code, "")
            self.assertEqual(completed.count(), 1)
            self.assertEqual(self.sub.next_payment_at, order.period_end)
        else:
            self.assertEqual(order.application_status, "blocked")
            self.assertEqual(order.application_code, "multiple_payments")
            self.assertFalse(completed.exists())
            self.assertEqual(order.events.filter(kind="application_blocked", code="multiple_payments").count(), 1)
            self.assertEqual(subscription_revision(self.sub), original_subscription)
