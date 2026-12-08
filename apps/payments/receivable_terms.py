"""Store a documented due date independently of the accounting facts and cash."""
from datetime import date
from decimal import Decimal
from zoneinfo import ZoneInfo

from django.db import connection, transaction
from django.db.models import OuterRef, Subquery
from django.utils import timezone
from rest_framework.exceptions import APIException, NotFound, ValidationError

from apps.businesses.models import Business
from apps.core.audit import write_actor_audit_log
from apps.core.domain_errors import InvalidTransition
from apps.core.idempotency import CRMCommandResult
from apps.core.models import AuditLog

from .balance_register import UNASSIGNED, confirmed_balances
from .journal_report import confirmed_journal
from .posted_facts import snapshot_cutoff
from .receivable_term_models import ReceivableTermRevision


AGING_STATES = ("overdue", "on_time", "no_due_date", "unverified")


class ReceivableTermsUnavailable(APIException):
    status_code = 409
    default_detail = "Receivable terms require the current platform schema."
    default_code = "setup_required"


def available():
    return ReceivableTermRevision._meta.db_table in connection.introspection.table_names()


def _versions_before(cutoff):
    return ReceivableTermRevision.objects.filter(recorded_at__lt=cutoff)


def _days_overdue(day, due_date):
    return max(0, (day - due_date).days)


def add_register_terms(business, day, rows):
    if not available():
        return "setup_required"
    source_ids = [row["source_fact"] for row in rows if row["balance"] is not None]
    versions = _versions_before(snapshot_cutoff(business, day))
    latest = versions.filter(event_id=OuterRef("event_id")).order_by("-revision").values("pk")[:1]
    terms = {event: (due_date, revision)
             for event, due_date, revision in versions.filter(event_id__in=source_ids, event__business=business,
                 pk=Subquery(latest)).order_by().values_list("event_id", "due_date", "revision")}
    for row in rows:
        due_date, revision = terms.get(row["source_fact"], (None, None))
        row.update(due_date=due_date.isoformat() if due_date else None,
                   days_overdue=_days_overdue(day, due_date) if due_date else None,
                   term_revision=revision)
    return "ready"


def aging_state(row):
    if row["balance"] is None:
        return "unverified"
    days = row["days_overdue"]
    if days is None:
        return "no_due_date"
    return "overdue" if days > 0 else "on_time"


def _charge(business, day, fact):
    result = confirmed_journal(business, start=date(2, 1, 1), end=day, branch=None,
                               kind="charges", fact=fact)
    if not result["rows"] or result["rows"][0]["visit"] is None:
        raise NotFound("No posted charge is available for this date.")
    return result["rows"][0]


def _balance(business, day, charge):
    result = confirmed_balances(business, day=day, branch=charge["branch"] or UNASSIGNED, register="receivables")
    if result["state"] == "ready":
        return next((row for row in result["rows"] if row["source_fact"] == charge["id"]), None)
    return {"balance": None, "issue": "too_many"}


def _serialized(term):
    return {"revision": term.revision, "due_date": term.due_date.isoformat(), "evidence": term.evidence,
            "recorded_at": term.recorded_at.isoformat()}


def history(business, *, fact, day, before=None):
    charge = _charge(business, day, fact)
    balance = _balance(business, day, charge)
    versions = _versions_before(snapshot_cutoff(business, day)).filter(event_id=fact)
    newest = versions.first()
    if before is not None:
        versions = versions.filter(revision__lt=before)
    page = list(versions[:51])
    amount = balance["balance"] if balance else None
    return {
        "source_fact": fact, "visit": charge["visit"], "branch": charge["branch"], "as_of": day.isoformat(),
        "balance": amount, "balance_issue": balance["issue"] if balance else None,
        "current": _serialized(newest) if newest else None,
        "days_overdue": _days_overdue(day, newest.due_date) if newest and amount is not None else None,
        "items": [_serialized(row) for row in page[:50]], "next": page[49].revision if len(page) > 50 else None,
    }


@transaction.atomic
def record(actor, business, *, fact, expected_revision, due_date, evidence):
    Business.objects.select_for_update().get(pk=business.pk)
    today = timezone.localdate(timezone=ZoneInfo(business.timezone))
    charge = _charge(business, today, fact)
    balance = _balance(business, today, charge)
    if not balance or balance["balance"] is None or Decimal(balance["balance"]) <= 0:
        raise InvalidTransition("A confirmed outstanding balance is required to record a due date.")
    if not 2 <= due_date.year <= 9998:
        raise ValidationError({"due_date": "Use a year between 0002 and 9998."})
    latest = ReceivableTermRevision.objects.filter(event_id=fact).values_list("revision", flat=True).first() or 0
    if latest != expected_revision:
        raise InvalidTransition("Review the latest due date before recording a new version.")
    term = ReceivableTermRevision.objects.create(event_id=fact, revision=latest + 1,
        due_date=due_date, evidence=evidence, recorded_by=actor)
    write_actor_audit_log(actor=actor, business=business, instance=term, action=AuditLog.Actions.CREATE,
                          metadata={"kind": "receivable_due_date", "fact": fact, "revision": term.revision})
    return CRMCommandResult(data=_serialized(term), status_code=201, resource=term)
