from zoneinfo import ZoneInfo

from django.db import connection
from django.utils import timezone
from rest_framework import serializers
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import APIException, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.businesses.access import Actions, Resources, can
from apps.businesses.models import RolePermission
from apps.core.idempotency import run_idempotent_crm_command

from . import receivable_terms
from .financial_periods import scoped_period_business
from .period_views import PeriodScope
from .receivable_term_models import ReceivableTermRevision


NO_STORE = {"Cache-Control": "private, no-store"}
MAX_REVISION = 2147483647


class ReceivableTermsUnavailable(APIException):
    status_code = 409
    default_detail = "Receivable terms require the current platform schema."
    default_code = "setup_required"


class TermHistory(PeriodScope):
    as_of = serializers.DateField(required=False)
    before = serializers.IntegerField(min_value=1, max_value=MAX_REVISION, required=False)


class TermRevision(PeriodScope):
    expected_revision = serializers.IntegerField(min_value=0, max_value=MAX_REVISION - 1)
    due_date = serializers.DateField()
    evidence = serializers.CharField(max_length=300)


@api_view(["GET", "POST"])
@permission_classes([IsAuthenticated])
def receivable_terms_view(request, fact):
    fact = serializers.IntegerField(min_value=1, max_value=9223372036854775807).run_validation(fact)
    writing = request.method == "POST"
    form = TermRevision(data=request.data) if writing else TermHistory(data=request.query_params)
    form.is_valid(raise_exception=True)
    data = dict(form.validated_data)
    actor = request.user
    business = scoped_period_business(actor, data.pop("business"), manage=writing)
    if ReceivableTermRevision._meta.db_table not in connection.introspection.table_names():
        if writing:
            raise ReceivableTermsUnavailable()
        return Response({"state": "setup_required"}, headers=NO_STORE)
    if writing:
        key = request.headers.get("Idempotency-Key")
        if not key:
            raise ValidationError({"idempotency_key": "This header is required."})
        result = run_idempotent_crm_command(actor=actor, business=business, action="receivable_term.record",
            idempotency_key=key, payload=data | {"fact": fact},
            operation=lambda: receivable_terms.record(actor, business, fact=fact, **data))
        return Response(result.data, status=result.status_code, headers=NO_STORE)
    today = timezone.localdate(timezone=ZoneInfo(business.timezone))
    day = data.get("as_of", today)
    if day > today or not 2 <= day.year <= 9998:
        raise ValidationError({"as_of": "Select a date through today in the business timezone."})
    report = receivable_terms.history(business, fact=fact, day=day, before=data.get("before"))
    can_manage = can(actor, business, Resources.PAYMENTS, Actions.MANAGE).scope == RolePermission.Scopes.BUSINESS
    can_record = day == today and report["balance"] is not None and can_manage
    return Response(report | {"state": "ready", "can_record": can_record, "currency": business.currency}, headers=NO_STORE)
