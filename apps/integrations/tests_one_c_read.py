from io import StringIO
from unittest.mock import Mock, patch
from uuid import UUID

from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import SimpleTestCase

from apps.integrations.one_c.base import OneCReadError
from apps.integrations.one_c.kz_accounting import PILOT_MAPPINGS
from apps.integrations.one_c.odata import DirectOData
from apps.integrations.one_c.read_core import EntityMapping, ReadScope, discover, scoped_sample
from apps.integrations.one_c.schema import parse_metadata, schema_fingerprint


METADATA = """<edmx:Edmx xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx"
  xmlns="http://schemas.microsoft.com/ado/2009/11/edm"><edmx:DataServices><Schema Namespace="StandardODATA">
  <EntityType Name="Catalog_Item"><Property Name="Ref_Key" Type="Edm.Guid" />
  <Property Name="Description" Type="Edm.String" /><Property Name="Company_Key" Type="Edm.Guid" /></EntityType>
  <EntityType Name="Unused"><Property Name="Salary" Type="Edm.String" /></EntityType>
  <EntityContainer Name="Main">
  <EntitySet Name="Catalog_Организации" EntityType="StandardODATA.Catalog_Item" />
  <EntitySet Name="Catalog_Номенклатура" EntityType="StandardODATA.Catalog_Item" />
  <EntitySet Name="Catalog_Контрагенты" EntityType="StandardODATA.Catalog_Item" />
  </EntityContainer></Schema></edmx:DataServices></edmx:Edmx>""".encode()
ORG = UUID(int=1)
REF = UUID(int=2)


class OneCReadCoreTests(SimpleTestCase):
    def setUp(self):
        self.transport = Mock()
        self.transport.metadata.return_value = METADATA
        self.scope = ReadScope(1, 5, ORG)
        self.mapping = EntityMapping("products", "Catalog_Номенклатура",
            (("id", "Ref_Key"), ("name", "Description"), ("organization", "Company_Key")))
        self.schema = parse_metadata(METADATA)
        self.row = {"Ref_Key": str(REF), "Description": "Synthetic item", "Company_Key": str(ORG), "Extra": "discarded"}

    def test_discovery_distinguishes_mapping_and_scope_from_live_confirmation(self):
        schema, digest, capabilities = discover(self.transport, PILOT_MAPPINGS)
        self.assertNotIn("Unused", schema)
        self.assertEqual(digest, schema_fingerprint(dict(reversed(list(schema.items())))))
        self.assertEqual(capabilities, {"organizations": "scope_available", "products": "organization_scope_required",
                                       "counterparties": "organization_scope_required"})
        changed = METADATA.replace(b'Name="Description" Type="Edm.String"', b'Name="Description" Type="Edm.Int32"')
        self.transport.metadata.return_value = changed
        _, updated_digest, actual = discover(self.transport, PILOT_MAPPINGS)
        self.assertNotEqual(digest, updated_digest)
        self.assertEqual(set(actual.values()), {"mapping_required"})

    def test_wrong_xml_and_dtd_are_rejected(self):
        for data in (b"<html />", b"<!DOCTYPE Edmx><Edmx />", b"\xff", b"<Edmx/>"):
            with self.subTest(data=data), self.assertRaises(OneCReadError):
                parse_metadata(data)

    def test_scope_filter_projection_and_stable_identity(self):
        self.transport.sample.return_value = [self.row, self.row]
        items = scoped_sample(self.transport, self.schema, self.mapping, self.scope)
        self.assertEqual(list(items.values()), [{"name": "Synthetic item"}])
        self.transport.sample.assert_called_with(self.mapping.entity, fields=("Ref_Key", "Description", "Company_Key"),
                                                limit=3, scope_filter=("Company_Key", ORG))
        alternate = scoped_sample(self.transport, self.schema, self.mapping, ReadScope(2, 5, ORG))
        self.assertTrue(set(items).isdisjoint(alternate))
        alternate = scoped_sample(self.transport, self.schema, self.mapping, ReadScope(1, 6, ORG))
        self.assertTrue(set(items).isdisjoint(alternate))
        self.assertEqual(items, scoped_sample(self.transport, self.schema, self.mapping, self.scope))

    def test_foreign_organization_and_unknown_mapping_fail_closed(self):
        for bad_row in ({"Company_Key": str(REF)}, {"Company_Key": None}, {"Ref_Key": "invalid"}):
            self.transport.sample.return_value = [self.row, self.row | bad_row]
            with self.assertRaisesMessage(OneCReadError, "unverified_record_scope"):
                scoped_sample(self.transport, self.schema, self.mapping, self.scope)
        self.transport.sample.reset_mock()
        with self.assertRaisesMessage(OneCReadError, "organization_scope_required"):
            scoped_sample(self.transport, self.schema, PILOT_MAPPINGS[1], self.scope)
        self.transport.sample.assert_not_called()

    def test_conflicting_duplicate_does_not_return_partial_data(self):
        self.transport.sample.return_value = [self.row, self.row | {"Description": "Changed"}]
        with self.assertRaisesMessage(OneCReadError, "conflicting_duplicate"):
            scoped_sample(self.transport, self.schema, self.mapping, self.scope)


class DirectODataTests(SimpleTestCase):
    publication = "https://host.example/erp/odata/standard.odata/"

    def test_scope_and_endpoint_rules_are_checked_before_network(self):
        for endpoint in (self.publication.replace("https:", "http:"), self.publication + "?next=queue",
                         self.publication.replace("host.example", "other.example"),
                         self.publication.replace("host.example", "name:secret@host.example")):
            with self.assertRaisesMessage(OneCReadError, "publication_not_allowed"):
                DirectOData(endpoint, allowed_hosts={"host.example"})
        with patch("apps.integrations.one_c.odata.requests.Session") as session:
            direct = DirectOData(self.publication, allowed_hosts={"host.example"})
            with self.assertRaisesMessage(OneCReadError, "invalid_query"):
                direct.sample("Catalog_Test", fields=("Ref_Key",), limit=1, scope_filter=("Ref_Key", "invalid"))
            session.assert_not_called()

    @patch("apps.integrations.one_c.odata.requests.Session")
    def test_401_403_redirect_and_transient_statuses_do_not_retry_or_read_payload(self, factory):
        session = factory.return_value.__enter__.return_value
        response = session.get.return_value.__enter__.return_value
        direct = DirectOData(self.publication, allowed_hosts={"host.example"}, auth=("user", "fake"))
        for status, code, retryable in ((401, "credentials_required", False), (403, "rights_required", False),
            (302, "unexpected_http_status", False), (503, "unexpected_http_status", True)):
            session.get.reset_mock()
            response.status_code = status
            with self.assertRaisesMessage(OneCReadError, code) as caught:
                direct.metadata()
            self.assertEqual(caught.exception.status, status)
            self.assertEqual(caught.exception.retryable, retryable)
            session.get.assert_called_once()
            self.assertFalse(session.get.call_args.kwargs["allow_redirects"])
            self.assertFalse(session.trust_env)
            response.iter_content.assert_not_called()

    @patch("apps.integrations.one_c.odata.requests.Session")
    def test_inspect_command_explains_401_and_stops_before_sampling(self, factory):
        session = factory.return_value.__enter__.return_value
        response = session.get.return_value.__enter__.return_value
        response.status_code = 401
        response.iter_content.return_value = (b"private reply details",)
        output = StringIO()

        with (
            patch("builtins.input", return_value="synthetic-service"),
            patch("getpass.getpass", return_value="synthetic-password"),
            self.assertRaisesMessage(CommandError, "Check the service username and password") as failure,
        ):
            call_command("one_c_inspect", endpoint=self.publication, allowed_host="host.example",
                         authenticate=True, isolated_test_db=True, stdout=output)

        self.assertIn("credentials_required (HTTP 401)", str(failure.exception))
        for private_value in ("synthetic-service", "synthetic-password", "private reply details"):
            self.assertNotIn(private_value, str(failure.exception))
        self.assertEqual(output.getvalue(), "")
        session.get.assert_called_once()
        self.assertTrue(session.get.call_args.args[0].endswith("/$metadata"))
        response.iter_content.assert_not_called()
