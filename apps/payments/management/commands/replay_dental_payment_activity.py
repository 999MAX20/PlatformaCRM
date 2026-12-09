from django.core.exceptions import ObjectDoesNotExist
from django.core.management.base import BaseCommand, CommandError

from apps.payments.finance_activity_outbox import replay_payment_activity


class Command(BaseCommand):
    help = "Restore the timeline entry of a single committed dental payment or refund."

    def add_arguments(self, parser):
        parser.add_argument("--business-id", type=int, required=True)
        parser.add_argument("--fact-id", type=int, required=True)

    def handle(self, *args, **options):
        try:
            restored = replay_payment_activity(business_id=options["business_id"], fact_id=options["fact_id"])
        except ObjectDoesNotExist:
            raise CommandError("No matching committed payment activity is available for this business.") from None
        self.stdout.write("Timeline entry restored." if restored else "Timeline entry already exists.")
