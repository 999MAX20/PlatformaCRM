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
from apps.businesses.models import BusinessMember
from apps.core.domain_errors import InvalidTransition
from apps.core.models import AuditLog
from apps.payments.models import FinancialEvent

from .models import LoyaltyProgram, LoyaltyProgramDraft
from .programs import revise_program


class ProgramFixture(SelectedFinancialSourceFixtures):
    url = "/api/loyalty-programs/"

    def setUp(self):
        super().setUp()
        self.scope = {"business": self.business.pk}
        self.terms = {"name": "Synthetic program", "method": "percent", "value": "12.50", "budget_points": "120.00",
                      "starts_on": "2026-12-01", "ends_on": "2026-12-31", "evidence": "Synthetic approval reference"}

    def create(self, *, key=None, audience="b2c", **terms):
        return self.api.post(self.url, self.scope | {"audience": audience, "terms": self.terms | terms},
                             format="json", HTTP_IDEMPOTENCY_KEY=key or uuid4().hex)

    def preview(self, program, revision=1, day="2026-12-08", amount="900.42"):
        return self.api.post(f"{self.url}{program}/preview/",
                             self.scope | {"day": day, "amount": amount, "revision": revision}, format="json")


class LoyaltyProgramTests(ProgramFixture, TestCase):
    def test_expiry_follows_exact_draft_version_and_export(self):
        first = self.create(expiry={"mode": "days", "days": 30})
        self.assertEqual(first.status_code, 201, first.data)
        program = first.data["id"]
        self.assertEqual(first.data["expiry"], {"mode": "days", "days": 30})
        self.assertEqual(self.preview(program).data["expiry"],
                         {"mode": "days", "days": 30, "expires_on": date(2027, 1, 7)})
        listing = self.api.get(self.url, self.scope | {"include_export": True}).data
        snapshot = listing["export"]["revision"]
        export = self.api.get(self.url + "csv/", self.scope | {"revision": snapshot})
        row = next(csv.DictReader(StringIO(export.content.decode("utf-8-sig"))))
        self.assertEqual((row["expiry_mode"], row["expiry_days"]), ("days", "30"))

        def revise(revision, **terms):
            return self.api.post(f"{self.url}{program}/drafts/", self.scope | {
                "expected_revision": revision, "terms": self.terms | terms,
            }, format="json", HTTP_IDEMPOTENCY_KEY=uuid4().hex)

        inherited = revise(1, value="10")
        self.assertEqual(inherited.data["expiry"], first.data["expiry"])
        replacement = revise(2, expiry={"mode": "never"})
        self.assertEqual(replacement.status_code, 201, replacement.data)
        self.assertEqual(self.preview(program, revision=3).data["expiry"], {"mode": "never", "days": None, "expires_on": None})
        self.assertEqual(self.preview(program, revision=1).data["expiry"]["expires_on"], date(2027, 1, 7))
        self.assertEqual(self.api.get(self.url + "csv/", self.scope | {"revision": snapshot}).status_code, 409)
        cleared = revise(3, expiry=None)
        self.assertEqual(cleared.status_code, 201, cleared.data)
        self.assertNotIn("expiry", self.preview(program, revision=4).data)
        self.assertFalse(FinancialEvent.objects.exists())

    def test_invalid_or_missing_expiry_configuration_preserves_legacy_programs(self):
        for expiry in ({"mode": "days"}, {"mode": "days", "days": 0}, {"mode": "never", "days": 1}):
            with self.subTest(expiry=expiry):
                self.assertEqual(self.create(expiry=expiry).status_code, 400)
        self.assertFalse(LoyaltyProgram.objects.exists())
        legacy = self.create()
        with patch("apps.loyalty.programs.expiry_available", return_value=False):
            self.assertFalse(self.api.get(self.url, self.scope).data["can_configure_expiry"])
            self.assertNotIn("expiry", self.preview(legacy.data["id"]).data)
            self.assertEqual(self.create(expiry={"mode": "never"}).status_code, 503)
            self.assertEqual(self.create().status_code, 201)
        edge = self.create(starts_on=None, ends_on=None, expiry={"mode": "days", "days": 1})
        self.assertIsNone(self.preview(edge.data["id"], day="9999-12-31").data["expiry"]["expires_on"])

    def test_dates_and_audience_restrict_latest_draft_and_export_together(self):
        early = self.create(name="=December draft").data
        self.create(name="January", starts_on="2027-01-01", ends_on="2027-01-31")
        undated = self.create(name="No dates", starts_on=None, ends_on=None).data
        self.create(name="B2B December", audience="b2b")
        open_start = self.create(name="Ending in December", starts_on=None).data
        self.create(name="Ends in November", starts_on=None, ends_on="2026-11-30")
        self.create(name="Starts late December", starts_on="2026-12-31", ends_on=None)
        selection = self.scope | {"audience": "b2c", "start": "2026-12-01", "end": "2026-12-01"}
        report = self.api.get(self.url, selection | {"include_export": "true"}).data
        self.assertEqual([row["id"] for row in report["items"]], [open_start["id"], early["id"]])
        csv_path = self.url + "csv/"
        params = selection | {"revision": report["export"]["revision"]}
        downloaded = self.api.get(csv_path, params)
        self.assertEqual(downloaded.status_code, 200, downloaded.content)
        self.assertEqual(downloaded["Cache-Control"], "private, no-store")
        rows = list(csv.DictReader(StringIO(downloaded.content.decode("utf-8-sig"))))
        self.assertEqual([(row["name"], row["budget_points"], row["starts_on"]) for row in rows],
                         [("Ending in December", "120.00", ""), ("'=December draft", "120.00", "2026-12-01")])
        self.assertNotIn("evidence", rows[0])
        self.assertIn(undated["id"], [row["id"] for row in self.api.get(self.url, self.scope).data["items"]])
        self.assertEqual(self.api.get(self.url, selection | {"end": "2026-11-30"}).status_code, 400)
        self.assertEqual(self.api.get(csv_path, params | {"audience": "b2b"}).status_code, 409)
        self.assertEqual(self.api.get(csv_path, params | {"end": "2026-12-02"}).status_code, 409)
        moved = self.api.post(f"{self.url}{early['id']}/drafts/", self.scope | {"expected_revision": 1,
            "terms": self.terms | {"starts_on": "2027-01-01", "ends_on": "2027-01-31"}},
            format="json", HTTP_IDEMPOTENCY_KEY=uuid4().hex)
        self.assertEqual(moved.status_code, 201, moved.data)
        self.assertEqual(self.api.get(csv_path, params).status_code, 409)
        updated = self.api.get(self.url, selection).data
        self.assertEqual([row["id"] for row in updated["items"]], [open_start["id"]])
        self.assertEqual(self.api.get(f"{self.url}{early['id']}/drafts/", self.scope).data["items"][1]["revision"], 1)
        self.assertIn("112.5525", self.preview(early["id"]).data["points"])
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.api.get(csv_path, params).status_code, 403)
        member = BusinessMember.objects.create(business=self.business, user=self.other_owner,
            role=BusinessMember.Roles.MANAGER, crm_access={"settings": {"view": "business"}})
        Branch.objects.create(business=self.business, name="Restricted branch")
        access = BranchAccess.objects.create(member=member, all_branches=True)
        permitted = self.api.get(self.url, selection | {"include_export": "true"}).data
        self.assertFalse(permitted["can_edit"])
        fresh = selection | {"revision": permitted["export"]["revision"]}
        self.assertEqual(self.api.get(csv_path, fresh).status_code, 200)
        access.all_branches = False
        access.save(update_fields=["all_branches"])
        self.assertEqual(self.api.get(csv_path, fresh).status_code, 403)
        self.assertFalse(FinancialEvent.objects.exists())

    @override_settings(EXPORT_SYNC_MAX_ROWS=51)
    def test_csv_includes_all_pages_within_the_limit(self):
        programs = LoyaltyProgram.objects.bulk_create([
            LoyaltyProgram(issuer=self.business, audience="b2c") for _ in range(51)
        ])
        LoyaltyProgramDraft.objects.bulk_create([
            LoyaltyProgramDraft(program=program, name=f"Draft {program.pk}", revision=1, method="fixed",
                                value=Decimal("1.00"), created_by=self.owner) for program in programs
        ])
        params = self.scope | {"include_export": "true"}
        first = self.api.get(self.url, params).data
        second = self.api.get(self.url, params | {"before": first["next"]}).data
        self.assertEqual((len(first["items"]), len(second["items"])), (50, 1))
        self.assertEqual(first["export"], second["export"])
        csv_path = self.url + "csv/"
        download = self.scope | {"revision": first["export"]["revision"]}
        result = self.api.get(csv_path, download)
        self.assertEqual(result.status_code, 200, result.content)
        rows = list(csv.DictReader(StringIO(result.content.decode("utf-8-sig"))))
        self.assertEqual([row["name"] for row in rows], [row["name"] for row in first["items"] + second["items"]])
        with self.settings(EXPORT_SYNC_MAX_ROWS=50):
            self.assertEqual(self.api.get(self.url, params).data["export"], {"state": "too_many", "limit": 50})
            self.assertEqual(self.api.get(csv_path, download).status_code, 409)
        empty = self.api.get(self.url, params | {"audience": "b2b"}).data
        exported = self.api.get(csv_path, self.scope | {"audience": "b2b", "revision": empty["export"]["revision"]})
        self.assertEqual(exported.status_code, 200, exported.content)
        self.assertEqual(len(exported.content.splitlines()), 1)

    def test_draft_budget_and_period_preview_do_not_post_points_or_money(self):
        response = self.create()
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data["value"], "12.50")
        program = response.data["id"]
        self.assertEqual(self.preview(program).data,
                         {"state": "estimate", "revision": 1, "points": "112.5525", "budget": "within"})
        self.assertEqual(self.preview(program, amount="1000").data["budget"], "exceeded")
        self.assertEqual(self.preview(program, day="2027-01-01").data["state"], "outside_period")
        self.assertEqual(self.preview(program, amount="0").status_code, 400)
        fixed = self.create(audience="b2b", method="fixed", value="30.00", budget_points=None)
        self.assertEqual(fixed.status_code, 201, fixed.data)
        self.assertEqual(self.preview(fixed.data["id"]).data["points"], "30")
        self.assertEqual(self.preview(fixed.data["id"]).data["budget"], "unknown")
        filtered = self.api.get(self.url, self.scope | {"audience": "b2b"})
        self.assertEqual([row["id"] for row in filtered.data["items"]], [fixed.data["id"]])
        self.assertFalse(FinancialEvent.objects.exists())
        self.assertEqual(LoyaltyProgramDraft.objects.count(), 2)

    def test_retries_new_versions_and_audit_preserve_version_one(self):
        token = uuid4().hex
        response = self.create(key=token)
        self.assertEqual(response.status_code, 201, response.data)
        program = response.data["id"]
        self.assertEqual(self.create(key=token).data["id"], program)
        self.assertEqual(self.create(key=token, value="13.00").status_code, 409)
        self.assertEqual(self.create(value="105.00").status_code, 400)
        self.assertEqual(self.create(ends_on="2026-11-30").status_code, 400)
        key = uuid4().hex
        url = f"{self.url}{program}/drafts/"
        payload = self.scope | {"expected_revision": 1, "terms": self.terms | {"value": "15.00"}}
        revision = self.api.post(url, payload, format="json", HTTP_IDEMPOTENCY_KEY=key)
        self.assertEqual(revision.status_code, 201, revision.data)
        self.assertEqual(self.api.post(url, payload, format="json", HTTP_IDEMPOTENCY_KEY=key).data["revision"], 2)
        self.assertEqual(self.api.post(url, payload, format="json", HTTP_IDEMPOTENCY_KEY=uuid4().hex).status_code, 409)
        versions = self.api.get(url, self.scope).data["items"]
        self.assertEqual([(row["revision"], row["value"]) for row in versions], [(2, "15.00"), (1, "12.50")])
        self.assertEqual(self.api.get(url, self.scope | {"before": 2}).data["items"], versions[1:])
        self.assertEqual(self.preview(program).data["points"], "112.5525")
        self.assertEqual(self.preview(program, revision=2).data["points"], "135.063")
        self.assertEqual(LoyaltyProgram.objects.count(), 1)
        self.assertEqual(AuditLog.objects.filter(business=self.business, metadata__kind="loyalty_program_draft").count(), 2)

    def test_foreign_and_branch_restricted_access_and_read_only_controls(self):
        program = self.create().data["id"]
        history = f"{self.url}{program}/drafts/"
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.api.get(self.url, self.scope).status_code, 403)
        self.assertEqual(self.api.get(history, {"business": self.other_business.pk}).status_code, 404)
        member = BusinessMember.objects.create(business=self.business, user=self.other_owner,
            role=BusinessMember.Roles.MANAGER, crm_access={"settings": {"view": "business"}})
        Branch.objects.create(business=self.business, name="Synthetic restricted branch")
        branch_access = BranchAccess.objects.create(member=member)
        self.assertEqual(self.api.get(self.url, self.scope).status_code, 403)
        branch_access.all_branches = True
        branch_access.save(update_fields=["all_branches"])
        report = self.api.get(self.url, self.scope)
        self.assertEqual(report.status_code, 200, report.data)
        self.assertFalse(report.data["can_edit"])
        self.assertEqual(self.preview(program).status_code, 200)
        self.assertEqual(self.create().status_code, 403)


@skipUnless(connection.vendor == "postgresql", "Requires PostgreSQL row locking")
class LoyaltyDraftConcurrencyTests(ProgramFixture, TransactionTestCase):
    def test_second_author_cannot_overwrite_the_latest_draft(self):
        program = self.create().data["id"]
        ready = Barrier(2, timeout=10)
        terms = self.terms | {"starts_on": date(2026, 12, 1), "ends_on": date(2026, 12, 31),
                              "budget_points": Decimal("120.00")}

        def revise(value):
            close_old_connections()
            try:
                ready.wait()
                result = revise_program(self.owner, self.business, program_id=program, expected_revision=1,
                                        terms=terms | {"value": value})
                return result.status_code
            except InvalidTransition:
                return 409
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(revise, [Decimal("15.00"), Decimal("17.00")])), [201, 409])
        self.assertEqual(LoyaltyProgramDraft.objects.count(), 2)
