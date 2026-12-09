import csv
from concurrent.futures import ThreadPoolExecutor
from io import StringIO
from threading import Barrier
from unittest import skipUnless
from uuid import uuid4

from django.db import close_old_connections, connection, connections
from django.test import TestCase, TransactionTestCase, override_settings
from rest_framework.test import APIClient

from apps.branches.models import Branch, BranchAccess
from apps.businesses.models import BusinessMember
from apps.clients.models import Client
from apps.core.models import AuditLog
from apps.payments.models import FinancialEvent

from .models import CustomerBonusAccount
from .tests_programs import ProgramFixture


class AccountFixture(ProgramFixture):
    def account_url(self, program):
        return f"{self.url}{program}/customer-accounts/"

    def prepare(self, program, client, *, revision=1, key=None, api=None):
        return (api or self.api).post(self.account_url(program),
            self.scope | {"client_id": client.pk, "expected_revision": revision},
            format="json", HTTP_IDEMPOTENCY_KEY=key or uuid4().hex)


class CustomerBonusAccountTests(AccountFixture, TestCase):
    def test_prepares_exact_client_once_per_program_and_preserves_the_version(self):
        first = Client.objects.create(business=self.business, full_name="Synthetic same name", phone="123456")
        second = Client.objects.create(business=self.business, full_name=first.full_name)
        program = self.create().data["id"]
        separate = self.create(name="Second program").data["id"]
        url = self.account_url(program)
        initial = self.api.get(url, self.scope)
        self.assertEqual(initial.data["items"], [])

        account = self.prepare(program, second, key="prepare-account")
        self.assertEqual(account.status_code, 201, account.data)
        self.assertEqual((account.data["client"], account.data["state"], account.data["prepared_in_revision"]),
                         (second.pk, "prepared", 1))
        self.assertEqual(self.prepare(program, second, key="prepare-account").data, account.data)
        duplicate = self.prepare(program, second)
        self.assertEqual(duplicate.status_code, 200)
        self.assertEqual(duplicate.data["id"], account.data["id"])
        self.assertEqual(self.prepare(separate, second).status_code, 201)
        self.assertEqual(self.api.get(url, self.scope).data["items"], [account.data])
        self.assertNotIn("phone", account.data)
        self.assertNotIn("balance", account.data)

        revised = self.api.post(f"{self.url}{program}/drafts/", self.scope | {
            "expected_revision": 1, "terms": self.terms | {"name": "Revised B2C"}},
            format="json", HTTP_IDEMPOTENCY_KEY=uuid4().hex)
        self.assertEqual(revised.status_code, 201, revised.data)
        self.assertEqual(self.prepare(program, first).status_code, 409)
        latest = self.api.get(url, self.scope).data
        self.assertEqual((latest["current_revision"], latest["items"][0]["prepared_in_revision"]), (2, 1))
        self.assertEqual(self.prepare(program, first, revision=2).status_code, 201)
        archived = self.api.post(f"/api/clients/{first.pk}/archive/", {"reason": "Synthetic inactive customer"}, format="json")
        self.assertEqual(archived.status_code, 200, archived.data)
        self.assertEqual(self.prepare(program, first, revision=2).status_code, 400)
        self.assertEqual(len(self.api.get(url, self.scope).data["items"]), 2)
        self.assertEqual(AuditLog.objects.filter(business=self.business, metadata__kind="loyalty_customer_account").count(), 3)
        first.delete()
        self.assertEqual(len(self.api.get(url, self.scope).data["items"]), 1)
        self.assertFalse(FinancialEvent.objects.exists())

    def test_scope_requires_clients_program_ownership_and_current_settings_rights(self):
        program = self.create().data["id"]
        corporate = self.create(audience="b2b").data["id"]
        url = self.account_url(program)
        client = Client.objects.create(business=self.business, full_name="Synthetic client")
        foreign = Client.objects.create(business=self.other_business, full_name="Foreign client")
        self.assertEqual(self.prepare(program, foreign).status_code, 400)
        self.assertEqual(self.prepare(corporate, client).status_code, 404)
        self.assertEqual(self.api.get(self.account_url(corporate), self.scope).status_code, 404)
        token = "customer-access-replay"
        self.assertEqual(self.prepare(program, client, key=token).status_code, 201)
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.api.get(url, self.scope).status_code, 403)
        self.assertEqual(self.api.get(url, {"business": self.other_business.pk}).status_code, 404)
        member = BusinessMember.objects.create(business=self.business, user=self.other_owner, role="manager",
            crm_access={"settings": {"view": "business"}})
        Branch.objects.create(business=self.business, name="Allowed test branch")
        access = BranchAccess.objects.create(member=member, all_branches=True)
        self.assertEqual(self.api.get(url, self.scope).status_code, 403)
        member.crm_access["clients"] = {"view": "business"}
        member.save(update_fields=["crm_access"])
        allowed = self.api.get(url, self.scope)
        self.assertEqual(allowed.status_code, 200, allowed.data)
        self.assertFalse(allowed.data["can_edit"])
        self.assertEqual(self.prepare(program, client, key=token).status_code, 403)
        access.all_branches = False
        access.save(update_fields=["all_branches"])
        self.assertEqual(self.api.get(url, self.scope).status_code, 403)

    def test_exact_client_filter_controls_list_and_versioned_csv(self):
        program = self.create().data["id"]
        other_program = self.create(name="Separate program").data["id"]
        first, second, empty = [
            Client.objects.create(business=self.business, full_name="Identical name", phone="1000")
            for _ in range(3)
        ]
        foreign = Client.objects.create(business=self.other_business, full_name="Foreign client")
        first_account = self.prepare(program, first).data
        self.prepare(other_program, second)
        url = self.account_url(program)
        export = f"{self.url}{program}/customer-accounts-csv/"
        filtered = self.scope | {"client_id": first.pk}
        selected = self.api.get(url, filtered | {"include_export": 1}).data
        self.assertEqual(selected["items"], [first_account])
        version = selected["export"]["revision"]
        only_first = filtered | {"revision": version}
        second_account = self.prepare(program, second).data

        self.assertEqual(self.api.get(url, self.scope | {"client_id": second.pk}).data["items"], [second_account])
        self.assertEqual(self.api.get(export, self.scope | {"client_id": second.pk, "revision": version}).status_code, 409)
        downloaded = self.api.get(export, only_first)
        self.assertEqual(downloaded.status_code, 200)
        rows = list(csv.DictReader(StringIO(downloaded.content.decode("utf-8-sig"))))
        self.assertEqual(rows, [{"program": str(program), "id": str(first_account["id"]), "client": str(first.pk),
            "prepared_in_revision": "1", "created_at": first_account["created_at"], "state": "prepared"}])
        self.assertNotIn(b"Identical name", downloaded.content)
        self.assertNotIn(b"phone", downloaded.content)
        self.assertEqual(self.api.get(url, self.scope | {"client_id": foreign.pk}).status_code, 400)
        self.assertEqual(self.api.get(export, only_first | {"client_id": foreign.pk}).status_code, 400)

        empty_scope = self.scope | {"client_id": empty.pk}
        empty_page = self.api.get(url, empty_scope | {"include_export": 1}).data
        self.assertEqual(empty_page["items"], [])
        downloaded = self.api.get(export, empty_scope | {"revision": empty_page["export"]["revision"]})
        self.assertEqual(len(downloaded.content.decode("utf-8-sig").splitlines()), 1)

        member = BusinessMember.objects.create(business=self.business, user=self.other_owner, role="manager",
            crm_access={"settings": {"view": "business"}, "clients": {"view": "business"}})
        branch_access = BranchAccess.objects.create(member=member, all_branches=True)
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.api.get(export, only_first).status_code, 200)
        branch_access.all_branches = False
        branch_access.save(update_fields=["all_branches"])
        Branch.objects.create(business=self.business, name="Branch now outside report scope")
        self.assertEqual(self.api.get(export, only_first).status_code, 403)
        self.assertEqual(CustomerBonusAccount.objects.count(), 3)
        self.assertFalse(FinancialEvent.objects.exists())

    @override_settings(EXPORT_SYNC_MAX_ROWS=52)
    def test_csv_spans_pages_and_rejects_stale_or_oversized_selections(self):
        program_id = self.create().data["id"]
        url = self.account_url(program_id)
        export = f"{self.url}{program_id}/customer-accounts-csv/"
        clients = Client.objects.bulk_create(Client(business=self.business, full_name=f"Generated client {i}") for i in range(53))
        CustomerBonusAccount.objects.bulk_create(
            CustomerBonusAccount(program_id=program_id, client=client, prepared_in_revision=1, created_by=self.owner)
            for client in clients[:51]
        )
        filters = self.scope | {"include_export": 1}
        first = self.api.get(url, filters).data
        second = self.api.get(url, filters | {"before": first["next"]}).data
        self.assertEqual((len(first["items"]), len(second["items"])), (50, 1))
        self.assertEqual(first["export"], second["export"])
        version = self.scope | {"revision": first["export"]["revision"]}
        downloaded = self.api.get(export, version)
        rows = list(csv.DictReader(StringIO(downloaded.content.decode("utf-8-sig"))))
        self.assertEqual([int(row["id"]) for row in rows], [row["id"] for row in first["items"] + second["items"]])
        self.assertEqual(self.prepare(program_id, clients[51]).status_code, 201)
        self.assertEqual(self.api.get(export, version).status_code, 409)
        self.assertEqual(self.prepare(program_id, clients[52]).status_code, 201)
        oversized = self.api.get(url, filters).data
        self.assertEqual(oversized["export"], {"state": "too_many", "limit": 52})
        self.assertEqual(len(oversized["items"]), 50)
        self.assertEqual(len(self.api.get(url, filters | {"before": oversized["next"]}).data["items"]), 3)


@skipUnless(connection.vendor == "postgresql", "Requires PostgreSQL row locking")
class ConcurrentCustomerBonusAccountTests(AccountFixture, TransactionTestCase):
    def test_two_requests_create_one_account(self):
        program = self.create().data["id"]
        client = Client.objects.create(business=self.business, full_name="Synthetic concurrent client")
        wait = Barrier(2, timeout=12)

        def request(key):
            close_old_connections()
            try:
                api = APIClient()
                api.force_authenticate(self.owner)
                wait.wait()
                result = self.prepare(program, client, key=key, api=api)
                return result.status_code, result.data["id"]
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as workers:
            outcomes = list(workers.map(request, ("first-account-submit", "second-account-submit")))
        self.assertEqual(sorted(status for status, _ in outcomes), [200, 201])
        self.assertEqual(len({identifier for _, identifier in outcomes}), 1)
        self.assertEqual(CustomerBonusAccount.objects.count(), 1)
