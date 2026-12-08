import csv
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from decimal import Decimal
from io import StringIO
from threading import Barrier
from unittest import skipUnless
from unittest.mock import patch
from uuid import uuid4

from django.db import close_old_connections, connection, connections
from django.test import TestCase, TransactionTestCase, override_settings

from apps.analytics.tests_manual_finance import SelectedFinancialSourceFixtures
from apps.branches.models import Branch, BranchAccess
from apps.businesses.models import Business, BusinessMember
from apps.core.domain_errors import InvalidTransition
from apps.core.models import AuditLog

from .bank_tariff_models import BankTariff, BankTariffDraft
from .bank_tariffs import create_tariff, revise_tariff
from .models import FinancialEvent, Payment


class BankTariffTests(SelectedFinancialSourceFixtures, TestCase):
    root = "/api/bank-tariffs/"

    def setUp(self):
        super().setUp()
        self.branch = Branch.objects.create(business=self.business, name="Tariff branch")
        self.terms = {"effective_from": "2026-12-01", "percent": "12", "fixed_fee": "0",
                      "rounding": "half_up", "evidence": "Synthetic agreement section 1"}
        self.identity = {"bank": "Example bank", "agreement": "Test agreement", "product": "Test 12-month plan",
                         "method": "installment", "installment_months": 12, "branch": self.branch.pk}
        self.scope = {"business": self.business.pk}
        self.payload = self.scope | {"identity": self.identity, "terms": self.terms}

    def post(self, path, payload, key=None):
        return self.api.post(path, payload, format="json", HTTP_IDEMPOTENCY_KEY=key or uuid4().hex)

    def test_version_history_preserves_the_old_estimate_and_replays_once(self):
        token = uuid4().hex
        first = self.post(self.root, self.payload, token)
        self.assertEqual(first.status_code, 201, first.data)
        replay = self.post(self.root, self.payload, token)
        self.assertEqual(replay.data["id"], first.data["id"])
        path = f"{self.root}{first.data['id']}/"
        latest = self.post(path + "versions/", self.scope | {"expected_revision": 1,
            "terms": self.terms | {"percent": "13", "effective_from": "2027-01-01"}})
        self.assertEqual(latest.status_code, 201, latest.data)
        self.assertEqual(self.post(path + "versions/", self.scope | {"expected_revision": 1, "terms": self.terms}).status_code, 409)
        versions = self.api.get(path, self.scope).data["items"]
        self.assertEqual([(row["revision"], row["percent"]) for row in versions], [(2, "13.0000"), (1, "12.0000")])
        old = self.api.get(path + "estimate/", self.scope | {"revision": 1, "gross": "150000"})
        self.assertEqual(old.data, {"state": "estimate", "currency": "KZT", "revision": 1,
                                    "gross": "150000.00", "fee": "18000.00", "net": "132000.00"})
        new = self.api.get(path + "estimate/", self.scope | {"revision": 2, "gross": "150000"})
        self.assertEqual(new.data["fee"], "19500.00")
        self.assertEqual(BankTariff.objects.count(), 1)
        self.assertEqual(BankTariffDraft.objects.count(), 2)
        self.assertFalse(FinancialEvent.objects.exists())
        self.assertFalse(Payment.objects.exists())

    def test_term_validation_bounds_rounding_and_permission(self):
        foreign = Branch.objects.create(business=self.other_business, name="Foreign branch")
        wrong_branch = self.payload | {"identity": self.identity | {"branch": foreign.pk}}
        self.assertEqual(self.post(self.root, wrong_branch).status_code, 400)
        wrong_terms = self.terms | {"minimum_fee": "4", "maximum_fee": "3"}
        self.assertEqual(self.post(self.root, self.payload | {"terms": wrong_terms}).status_code, 400)
        terms = self.terms | {"percent": "1.25", "minimum_fee": "0.03", "maximum_fee": "0.04", "rounding": "half_even"}
        created = self.post(self.root, self.payload | {"terms": terms})
        self.assertEqual(created.status_code, 201, created.data)
        estimate = f"{self.root}{created.data['id']}/estimate/"
        for gross, fee in (("1", "0.03"), ("2.80", "0.04"), ("10", "0.04")):
            result = self.api.get(estimate, self.scope | {"revision": 1, "gross": gross})
            self.assertEqual(result.data["fee"], fee)
        revised = self.post(f"{self.root}{created.data['id']}/versions/", self.scope | {"expected_revision": 1,
            "terms": terms | {"minimum_fee": None, "maximum_fee": None}})
        self.assertEqual(revised.status_code, 201, revised.data)
        self.assertEqual(self.api.get(estimate, self.scope | {"revision": 2, "gross": "2.00"}).data["fee"], "0.02")
        self.assertEqual(self.api.get(self.root, self.scope | {"method": "card"}).data["items"], [])
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.api.get(self.root, self.scope).status_code, 403)
        member = BusinessMember.objects.create(business=self.business, user=self.other_owner, role=BusinessMember.Roles.ACCOUNTANT,
            crm_access={resource: {"view": "business"} for resource in ("payments", "clients", "billing")})
        BranchAccess.objects.create(member=member, all_branches=True)
        read = self.api.get(self.root, self.scope)
        self.assertEqual(read.status_code, 200, read.data)
        self.assertFalse(read.data["can_manage"])
        self.assertEqual(self.post(self.root, self.payload).status_code, 403)

    def test_audit_failure_rolls_back_the_draft(self):
        key = uuid4().hex
        with patch("apps.payments.bank_tariffs.write_actor_audit_log", side_effect=RuntimeError("Audit unavailable")):
            self.assertEqual(self.post(self.root, self.payload, key).status_code, 500)
        self.assertFalse(BankTariff.objects.exists())
        self.assertFalse(BankTariffDraft.objects.exists())
        self.assertEqual(self.post(self.root, self.payload, key).status_code, 201)

    def test_csv_reuses_the_filtered_list_and_revalidates_its_revision(self):
        other_branch = Branch.objects.create(business=self.business, name="Another tariff branch")
        original = self.post(self.root, self.payload | {"identity": self.identity | {"bank": "=Synthetic bank"}}).data
        outside = self.post(self.root, self.payload | {
            "identity": self.identity | {"branch": other_branch.pk, "method": "card", "installment_months": None},
        }).data
        filters = self.scope | {"method": "installment", "branch": self.branch.pk}
        list_response = self.api.get(self.root, filters | {"include_export": "true"})
        self.assertEqual([item["id"] for item in list_response.data["items"]], [original["id"]])
        csv_path = self.root + "csv/"
        params = filters | {"revision": list_response.data["export"]["revision"]}
        downloaded = self.api.get(csv_path, params)
        self.assertEqual(downloaded.status_code, 200, downloaded.content)
        self.assertEqual(downloaded["Cache-Control"], "private, no-store")
        rows = list(csv.DictReader(StringIO(downloaded.content.decode("utf-8-sig"))))
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["bank"], "'=Synthetic bank")
        for field in ("state", "percent", "fixed_fee", "branch_name", "agreement", "product", "evidence"):
            self.assertEqual(rows[0][field], list_response.data["items"][0][field])
        self.assertEqual(rows[0]["minimum_fee"], "")
        self.assertNotIn("created_by", rows[0])
        self.assertTrue(AuditLog.objects.filter(business=self.business, metadata__entity_type="bank_tariff_draft",
                                                metadata__kind="export", metadata__count=1).exists())
        new_terms = self.scope | {"expected_revision": 1, "terms": self.terms | {"percent": "13"}}
        self.assertEqual(self.post(f"{self.root}{outside['id']}/versions/", new_terms).status_code, 201)
        self.assertEqual(self.api.get(csv_path, params).content, downloaded.content)
        self.assertEqual(self.api.get(csv_path, params | {"method": "card"}).status_code, 409)
        self.assertEqual(self.post(f"{self.root}{original['id']}/versions/", new_terms).status_code, 201)
        self.assertEqual(self.api.get(csv_path, params).status_code, 409)
        after = self.api.get(self.root, filters | {"include_export": "true"}).data
        updated = self.api.get(csv_path, filters | {"revision": after["export"]["revision"]})
        updated_rows = list(csv.DictReader(StringIO(updated.content.decode("utf-8-sig"))))
        self.assertEqual([(row["revision"], row["percent"]) for row in updated_rows], [("2", "13.0000")])
        foreign = Branch.objects.create(business=self.other_business, name="Foreign tariff branch")
        self.assertEqual(self.api.get(csv_path, params | {"branch": foreign.pk}).status_code, 400)
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.api.get(csv_path, params).status_code, 403)
        member = BusinessMember.objects.create(business=self.business, user=self.other_owner, role=BusinessMember.Roles.ACCOUNTANT,
            crm_access={resource: {"view": "business"} for resource in ("payments", "clients", "billing")})
        grant = BranchAccess.objects.create(member=member, all_branches=True)
        accountant = self.api.get(self.root, filters | {"include_export": "true"}).data
        self.assertFalse(accountant["can_manage"])
        read_params = filters | {"revision": accountant["export"]["revision"]}
        self.assertEqual(self.api.get(csv_path, read_params).status_code, 200)
        grant.all_branches = False
        grant.save(update_fields=["all_branches"])
        self.assertEqual(self.api.get(csv_path, read_params).status_code, 403)
        self.assertFalse(FinancialEvent.objects.exists())
        self.assertFalse(Payment.objects.exists())

    @override_settings(EXPORT_SYNC_MAX_ROWS=51)
    def test_csv_spans_pages_and_rejects_exports_above_the_limit(self):
        identities = BankTariff.objects.bulk_create([
            BankTariff(business=self.business, branch=self.branch, bank="Synthetic bank", method="card",
                       product="Card", agreement=f"Tariff {index}")
            for index in range(51)
        ])
        BankTariffDraft.objects.bulk_create([
            BankTariffDraft(tariff=identity, revision=1, created_by=self.owner, **self.terms) for identity in identities
        ])
        params = self.scope | {"include_export": "true"}
        first = self.api.get(self.root, params).data
        self.assertEqual(len(first["items"]), 50)
        second = self.api.get(self.root, params | {"before": first["next"]}).data
        self.assertEqual(len(second["items"]), 1)
        self.assertEqual(first["export"], second["export"])
        csv_path = self.root + "csv/"
        export_params = self.scope | {"revision": first["export"]["revision"]}
        response = self.api.get(csv_path, export_params)
        self.assertEqual(response.status_code, 200, response.content)
        rows = list(csv.DictReader(StringIO(response.content.decode("utf-8-sig"))))
        displayed = first["items"] + second["items"]
        self.assertEqual([row["agreement"] for row in rows], [row["agreement"] for row in displayed])
        with self.settings(EXPORT_SYNC_MAX_ROWS=50):
            self.assertEqual(self.api.get(self.root, params).data["export"], {"state": "too_many", "limit": 50})
            self.assertEqual(self.api.get(csv_path, export_params).status_code, 409)
        empty = self.api.get(self.root, params | {"method": "qr"}).data
        self.assertEqual(empty["items"], [])
        downloaded = self.api.get(csv_path, self.scope | {"method": "qr", "revision": empty["export"]["revision"]})
        self.assertEqual(downloaded.status_code, 200, downloaded.content)
        self.assertEqual(len(downloaded.content.decode("utf-8-sig").splitlines()), 1)

    @override_settings(EXPORT_SYNC_MAX_ROWS=1)
    def test_bank_agreement_and_months_filter_the_same_drafts_and_csv(self):
        chosen = self.post(self.root, self.payload | {"identity": self.identity | {
            "bank": "Example West Bank", "agreement": "QA-12", "installment_months": 12,
        }}).data
        different_term = self.post(self.root, self.payload | {"identity": self.identity | {
            "bank": "Example West Bank", "agreement": "QA-12", "installment_months": 24,
        }}).data
        self.post(self.root, self.payload | {"identity": self.identity | {
            "bank": "Example West Bank", "agreement": "QA-120", "installment_months": 12,
        }})
        self.post(self.root, self.payload | {"identity": self.identity | {
            "bank": "Example East Bank", "agreement": "QA-12", "installment_months": 12,
        }})
        params = self.scope | {"branch": self.branch.pk, "method": "installment",
            "bank": "west bank", "agreement": "qa-12", "installment_months": 12}
        request = params | {"include_export": "true"}
        result = self.api.get(self.root, request)
        self.assertEqual(result.status_code, 200, result.data)
        self.assertEqual([item["id"] for item in result.data["items"]], [chosen["id"]])
        self.assertEqual(self.api.get(self.root, self.scope | {"include_export": "true"}).data["export"]["state"], "too_many")
        self.assertEqual(self.api.get(self.root, request | {"installment_months": 24}).data["items"][0]["id"], different_term["id"])
        self.assertEqual(self.api.get(self.root, request | {"installment_months": 0}).status_code, 400)
        self.assertEqual(self.api.get(self.root, request | {"method": "card"}).data["items"], [])
        csv_path = self.root + "csv/"
        scope = params | {"revision": result.data["export"]["revision"]}
        downloaded = self.api.get(csv_path, scope)
        rows = list(csv.DictReader(StringIO(downloaded.content.decode("utf-8-sig"))))
        self.assertEqual([(row["bank"], row["agreement"], row["installment_months"]) for row in rows],
                         [("Example West Bank", "QA-12", "12")])
        self.assertEqual(self.api.get(csv_path, scope | {"bank": "Example West Bank"}).status_code, 409)
        revised = self.scope | {"expected_revision": 1, "terms": self.terms | {"percent": "13"}}
        self.assertEqual(self.post(f"{self.root}{different_term['id']}/versions/", revised).status_code, 201)
        self.assertEqual(self.api.get(csv_path, scope).content, downloaded.content)
        self.assertEqual(self.post(f"{self.root}{chosen['id']}/versions/", revised).status_code, 201)
        self.assertEqual(self.api.get(csv_path, scope).status_code, 409)


@skipUnless(connection.vendor == "postgresql", "Requires PostgreSQL row locking")
class BankTariffConcurrencyTests(TransactionTestCase):
    def test_two_writers_cannot_create_the_same_revision(self):
        from django.contrib.auth import get_user_model

        actor = get_user_model().objects.create_user(username="bank-tariff-test", email="bank-tariff-test@example.test")
        business = Business.objects.create(owner=actor, name="Synthetic bank tariff", slug="synthetic-bank-tariff")
        terms = {"percent": Decimal("12"), "fixed_fee": Decimal("0"), "rounding": "half_up", "effective_from": date(2026, 12, 1),
                 "evidence": "Synthetic contract"}
        original = create_tariff(actor, business, identity={"bank": "Test bank", "product": "Card", "method": "card",
                                                           "agreement": "Test #1"}, terms=terms)
        gate = Barrier(2, timeout=10)

        def change(percent):
            close_old_connections()
            try:
                gate.wait()
                return revise_tariff(actor, business, tariff_id=original.data["id"], expected_revision=1,
                                     terms=terms | {"percent": Decimal(percent)}).status_code
            except InvalidTransition:
                return 409
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as executor:
            self.assertEqual(sorted(executor.map(change, ["14", "15"])), [201, 409])
        self.assertEqual(list(BankTariffDraft.objects.values_list("revision", flat=True)), [2, 1])
