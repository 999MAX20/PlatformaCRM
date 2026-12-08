import json
from datetime import date
from zoneinfo import ZoneInfoNotFoundError
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from apps.businesses.models import Business
from apps.payments.history_reconciliation import reconcile_dental_history
from apps.payments.payment_sample import PaymentSampleError, compare_payment_sample, read_payment_sample


class Command(BaseCommand):
    help = "Read-only comparison of financial sources and their events for one dental business."

    def add_arguments(self, parser):
        parser.add_argument("--business-id", type=int, required=True)
        parser.add_argument("--start-date", type=date.fromisoformat, required=True)
        parser.add_argument("--end-date-exclusive", type=date.fromisoformat, required=True)
        parser.add_argument("--issue-limit", type=int, default=10)
        parser.add_argument("--payment-sample", type=Path, help="Normalized CSV with manually confirmed CRM payment IDs.")

    def handle(self, *args, **options):
        start, end = options["start_date"], options["end_date_exclusive"]
        if start >= end:
            raise CommandError("The selected period must end after its start.")
        limit = options["issue_limit"]
        if not 0 <= limit <= 50:
            raise CommandError("Issue sample size must be between 0 and 50 per source.")
        business = Business.objects.filter(pk=options["business_id"],
            business_type=Business.BusinessTypes.DENTISTRY).first()
        if business is None:
            raise CommandError("Select an existing dental business.")
        try:
            result = reconcile_dental_history(business, start_date=start, end_date=end, issue_limit=limit)
            if options["payment_sample"] is not None:
                with options["payment_sample"].open("rb") as source:
                    sample = read_payment_sample(source)
                result["payment_sample"] = compare_payment_sample(business, sample, start_date=start,
                    end_date=end, issue_limit=limit)
        except PaymentSampleError as error:
            raise CommandError(str(error)) from None
        except OSError:
            raise CommandError("The payment sample could not be read.") from None
        except (ValueError, ZoneInfoNotFoundError):
            raise CommandError("The business timezone is invalid.") from None
        self.stdout.write(json.dumps(result, sort_keys=True))
