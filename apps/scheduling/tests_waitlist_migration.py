from datetime import timedelta

from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.test import TransactionTestCase
from django.utils import timezone


class WaitlistMigrationTests(TransactionTestCase):
    def test_upgrade_preserves_legacy_consent_and_booking_links(self):
        previous = [("scheduling", "0017_appointment_waitlist")]
        executor = MigrationExecutor(connection)
        leaves = executor.loader.graph.leaf_nodes()
        executor.migrate(previous)
        try:
            executor = MigrationExecutor(connection)
            old = executor.loader.project_state(list(executor.loader.applied_migrations)).apps
            actor = old.get_model("accounts", "User").objects.create(
                username="legacy-waitlist", email="legacy-waitlist@example.test")
            business = old.get_model("businesses", "Business").objects.create(owner=actor, name="Older clinic", slug="waitlist-upgrade")
            branch = old.get_model("branches", "Branch").objects.create(business=business, name="Branch")
            service = old.get_model("services", "Service").objects.create(business=business, name="Exam", duration_minutes=30)
            client = old.get_model("clients", "Client").objects.create(business=business, full_name="Synthetic patient")
            start = timezone.now() + timedelta(days=2)
            end = start + timedelta(minutes=30)
            appointment = old.get_model("scheduling", "Appointment")
            visit = appointment.objects.create(business=business, branch=branch, service=service, client=client, start_at=start, end_at=end)
            cancelled = appointment.objects.create(business=business, branch=branch, service=service, client=client,
                start_at=start, end_at=end, status="cancelled")
            entry = old.get_model("scheduling", "WaitlistEntry")
            offer = old.get_model("scheduling", "WaitlistOffer")
            for status in ("booked", "accepted"):
                row = entry.objects.create(business=business, client=client, service=service, branch=branch, created_by=actor,
                    from_date=start.date(), to_date=start.date(), appointment=visit if status == "booked" else None,
                    closed_at=start if status == "booked" else None)
                offer.objects.create(entry=row, cancelled_visit=cancelled, starts_at=start, ends_at=end, state=status,
                    offered_by=actor, consent_by=actor, consent_at=start, consent_channel="phone")

            MigrationExecutor(connection).migrate(leaves)
            current = MigrationExecutor(connection).loader.project_state(leaves).apps
            offers = current.get_model("scheduling", "WaitlistOffer").objects.order_by("pk")
            self.assertEqual(list(offers.values_list("state", "entry__appointment_id", "consent_by_id", "consent_at", "source_appointment_id")),
                [("booked", visit.pk, actor.pk, start, None), ("accepted", None, actor.pk, start, None)])
        finally:
            MigrationExecutor(connection).migrate(leaves)
