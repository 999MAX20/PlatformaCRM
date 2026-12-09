import csv
from io import StringIO
from uuid import uuid4

from django.test import TestCase

from apps.branches.models import BranchAccess
from apps.businesses.models import Business, BusinessMember
from apps.core.models import AuditLog
from apps.payments.models import FinancialEvent, Payment

from .models import CompanyBonusAccount
from .tests_programs import ProgramFixture


class CompanyBonusAccountTests(ProgramFixture, TestCase):
    def setUp(self):
        super().setUp()
        self.program = self.create(audience="b2b").data["id"]
        self.first = Business.objects.create(owner=self.owner, name="=Synthetic same name", slug="loyalty-first")
        self.second = Business.objects.create(owner=self.owner, name=self.first.name, slug="loyalty-second")
        self.accounts_url = f"{self.url}{self.program}/company-accounts/"
        self.csv_url = f"{self.url}{self.program}/company-accounts-csv/"

    def prepare(self, business, *, revision=1, key=None, url=None):
        return self.api.post(url or self.accounts_url,
                             self.scope | {"beneficiary_id": business.pk, "expected_revision": revision},
                             format="json", HTTP_IDEMPOTENCY_KEY=key or uuid4().hex)

    def test_exact_company_in_points_with_idempotency_and_current_draft(self):
        self.assertEqual(self.api.get(self.accounts_url, self.scope).data["items"], [])
        account = self.prepare(self.second, key="company-prepare")
        self.assertEqual(account.status_code, 201, account.data)
        self.assertEqual((account.data["beneficiary"], account.data["unit"], account.data["state"]),
                         (self.second.pk, "points", "prepared"))
        self.assertNotIn("balance", account.data)
        self.assertEqual(self.prepare(self.second, key="company-prepare").data, account.data)
        self.assertEqual(self.prepare(self.first, key="company-prepare").status_code, 409)
        self.assertEqual(self.prepare(self.second).status_code, 200)
        revised = self.api.post(f"{self.url}{self.program}/drafts/", self.scope | {
            "expected_revision": 1, "terms": self.terms | {"name": "Revised B2B"},
        }, format="json", HTTP_IDEMPOTENCY_KEY=uuid4().hex)
        self.assertEqual(revised.status_code, 201, revised.data)
        self.assertEqual(self.prepare(self.first).status_code, 409)
        self.assertEqual(self.prepare(self.first, revision=2).status_code, 201)
        self.assertEqual(CompanyBonusAccount.objects.count(), 2)
        self.assertEqual(AuditLog.objects.filter(metadata__kind="loyalty_company_account").count(), 2)
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())

    def test_scope_is_checked_before_listing_and_replaying_a_saved_request(self):
        self.assertEqual(self.prepare(self.business).status_code, 400)
        self.assertEqual(self.prepare(self.other_business).status_code, 400)
        self.first.status = Business.Statuses.BLOCKED
        self.first.save(update_fields=["status"])
        self.assertEqual(self.prepare(self.first).status_code, 400)
        ordinary = self.create(audience="b2c").data["id"]
        self.assertEqual(self.prepare(self.second, url=f"{self.url}{ordinary}/company-accounts/").status_code, 404)
        self.assertEqual(self.prepare(self.second, key="company-owner-replay").status_code, 201)

        member = BusinessMember.objects.create(business=self.business, user=self.other_owner, role="manager",
            crm_access={"settings": {"view": "business", "update": "business"}})
        BranchAccess.objects.create(member=member, all_branches=True)
        self.api.force_authenticate(self.other_owner)
        self.assertFalse(self.api.get(self.url, self.scope).data["can_open_company_accounts"])
        self.assertEqual(self.api.get(self.accounts_url, self.scope).status_code, 403)
        self.assertEqual(self.api.get(self.accounts_url, {"business": self.other_business.pk}).status_code, 404)
        self.assertEqual(self.prepare(self.second, key="company-owner-replay").status_code, 403)

    def test_filter_and_export_share_current_owner_scope(self):
        self.prepare(self.first)
        second_account = self.prepare(self.second, key="company-owner-change").data
        filters = self.scope | {"beneficiary_id": self.second.pk}
        report = self.api.get(self.accounts_url, filters | {"include_export": 1}).data
        self.assertEqual(report["items"], [second_account])
        export = filters | {"revision": report["export"]["revision"]}
        result = self.api.get(self.csv_url, export)
        self.assertEqual(result.status_code, 200)
        row, = csv.DictReader(StringIO(result.content.decode("utf-8")))
        self.assertEqual(dict(row), {"program": str(self.program), "id": str(second_account["id"]),
            "beneficiary": str(self.second.pk), "beneficiary_name": "'" + self.second.name,
            "unit": "points", "prepared_in_revision": "1", "created_at": second_account["created_at"], "state": "prepared"})
        self.assertEqual(self.api.get(self.csv_url, export | {"beneficiary_id": self.first.pk}).status_code, 409)
        unfiltered = self.api.get(self.accounts_url, self.scope | {"include_export": 1}).data

        Business.objects.filter(pk=self.second.pk).update(owner=self.other_owner)
        self.assertEqual(self.prepare(self.second, key="company-owner-change").status_code, 400)
        self.assertEqual(self.api.get(self.csv_url, export).status_code, 400)
        self.assertEqual(self.api.get(self.csv_url, self.scope |
            {"revision": unfiltered["export"]["revision"]}).status_code, 409)
        items = self.api.get(self.accounts_url, self.scope).data["items"]
        self.assertEqual([item["beneficiary"] for item in items], [self.first.pk])
        self.assertEqual(CompanyBonusAccount.objects.count(), 2)
