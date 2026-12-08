from unittest import skipUnless

from django.db import connection
from django.test import TransactionTestCase, override_settings

from . import tests_encounter_services as fixtures
from . import tests_order_concurrency as races
from .encounter_content import read_encounter_revision
from .models import MedicalAuditEvent, MedicalEncounterRevision
from .tests_patient_services import key


@skipUnless(connection.vendor == "postgresql", "Encounter draft races require PostgreSQL row locks")
@override_settings(MEDICAL_DATA_KEYS={"test": key(7)}, MEDICAL_DATA_ACTIVE_KEY_ID="test",
                   MEDICAL_IDENTITY_INDEX_KEY=key(8))
class EncounterDraftConcurrencyTests(TransactionTestCase):
    parallel = races.OrderConcurrencyTests.parallel
    save = fixtures.PrimaryEncounterDraftTests.save

    def setUp(self):
        fixtures.PrimaryEncounterDraftTests.setUpTestData.__func__(self)
        fixtures.PrimaryEncounterDraftTests.setUp(self)

    def test_simultaneous_retries_return_one_saved_revision(self):
        first, second = self.parallel([self.save, self.save])
        self.assertEqual(first[0].pk, second[0].pk)
        self.assertCountEqual([first[1], second[1]], [False, True])
        self.assertEqual(MedicalEncounterRevision.objects.filter(encounter=self.encounter_record).count(), 2)
        self.assertEqual(MedicalAuditEvent.objects.filter(encounter_version=first[0]).count(), 1)

    def test_two_payloads_with_the_same_base_cannot_overwrite_each_other(self):
        proposals = ["Synthetic first tab", "Synthetic second tab"]
        results = self.parallel([
            lambda: self.save(content={"complaints": proposals[0]}, idempotency_key="first-tab"),
            lambda: self.save(content={"complaints": proposals[1]}, idempotency_key="second-tab"),
        ])
        self.assertEqual(results.count("conflict"), 1)
        winning_index = int(results[0] == "conflict")
        version, replayed = results[winning_index]
        self.assertFalse(replayed)
        self.assertEqual(version.revision, 2)
        self.assertEqual(read_encounter_revision(version)["content"], {"complaints": proposals[winning_index]})
        self.assertEqual(MedicalEncounterRevision.objects.filter(encounter=self.encounter_record).count(), 2)
        self.assertEqual(MedicalAuditEvent.objects.filter(encounter_version=version).count(), 1)
