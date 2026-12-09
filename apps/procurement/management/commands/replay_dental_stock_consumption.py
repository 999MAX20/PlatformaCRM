from django.core.exceptions import ObjectDoesNotExist
from django.core.management.base import BaseCommand, CommandError

from apps.procurement.stock_consumption_outbox import replay_consumption_audit


class Command(BaseCommand):
    help = "Restore the audit of a single committed dental stock issue."

    def add_arguments(self, parser):
        parser.add_argument("--business-id", type=int, required=True)
        parser.add_argument("--movement-id", type=int, required=True)

    def handle(self, *args, **options):
        try:
            restored = replay_consumption_audit(business_id=options["business_id"], movement_id=options["movement_id"])
        except ObjectDoesNotExist:
            raise CommandError("No matching committed stock issue is available for this business.") from None
        self.stdout.write("Stock audit restored." if restored else "Stock audit already exists.")
