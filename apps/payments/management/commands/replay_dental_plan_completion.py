from django.core.exceptions import ObjectDoesNotExist
from django.core.management.base import BaseCommand, CommandError

from apps.payments.plan_completion_outbox import replay_plan_completion_activity


class Command(BaseCommand):
    help = "Restore the timeline entry of a single committed dental plan completion."

    def add_arguments(self, parser):
        parser.add_argument("--business-id", type=int, required=True)
        parser.add_argument("--fact-id", type=int, required=True)

    def handle(self, *args, **options):
        try:
            restored = replay_plan_completion_activity(business_id=options["business_id"], fact_id=options["fact_id"])
        except ObjectDoesNotExist:
            raise CommandError("No matching committed plan completion is available for this business.") from None
        self.stdout.write("Timeline entry restored." if restored else "Timeline entry already exists.")
