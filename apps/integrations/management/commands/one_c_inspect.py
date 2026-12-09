import getpass
import json

from django.core.management.base import BaseCommand, CommandError

from apps.integrations.one_c.base import OneCReadError
from apps.integrations.one_c.kz_accounting import PILOT_MAPPINGS
from apps.integrations.one_c.odata import DirectOData
from apps.integrations.one_c.read_core import discover


class Command(BaseCommand):
    help = "Read metadata from an approved 1C endpoint, with optional sampling of a disposable test database."

    def add_arguments(self, parser):
        parser.add_argument("--endpoint", required=True)
        parser.add_argument("--allowed-host", required=True)
        parser.add_argument("--authenticate", action="store_true")
        parser.add_argument("--isolated-test-db", action="store_true",
                            help="Sample up to three rows per catalog in an explicitly isolated test database.")

    def handle(self, **options):
        if options["isolated_test_db"] and not options["authenticate"]:
            raise CommandError("Test sampling requires authentication.")
        auth = None
        if options["authenticate"]:
            user = input("1C service username: ").strip()
            password = getpass.getpass("1C service password: ")
            if not user or not password or ":" in user:
                raise CommandError("Invalid service credentials.")
            auth = (user, password)
        try:
            transport = DirectOData(options["endpoint"], allowed_hosts={options["allowed_host"]}, auth=auth)
            schema, fingerprint, capabilities = discover(transport, PILOT_MAPPINGS)
            self.stdout.write(json.dumps({"metadata": "read", "entity_count": len(schema), "schema_hash": fingerprint,
                                         "capabilities": capabilities}, ensure_ascii=False))
            if options["isolated_test_db"]:
                output = {}
                for mapping in PILOT_MAPPINGS:
                    try:
                        fields = mapping.validate(schema)
                        rows = transport.sample(mapping.entity, fields=tuple(fields.values()), limit=3, scope_filter=None)
                    except OneCReadError as exc:
                        output[mapping.kind] = {"error": exc.code, "http": exc.status}
                    else:
                        output[mapping.kind] = {"rows_read": len(rows), "returned_fields":
                            sorted({field for field in fields.values() if any(field in row for row in rows)})}
                self.stdout.write(json.dumps(output, ensure_ascii=False))
                if any("error" in result for result in output.values()):
                    raise CommandError("One or more test catalogs could not be read.")
        except OneCReadError as exc:
            diagnostic = f"{exc.code} (HTTP {exc.status or 'n/a'})"
            if exc.code == "credentials_required":
                diagnostic += ". 1C denied access. Check the service username and password for this publication."
            raise CommandError(diagnostic) from None
