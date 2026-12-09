from decimal import Decimal

from django.db import connection
from rest_framework import serializers
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import APIException, PermissionDenied, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.businesses.access import Actions, user_is_business_owner
from apps.core.domain_errors import InvalidTransition
from apps.core.idempotency import run_idempotent_crm_command

from .payroll_terms import employee_terms_member, fixed_terms_history, save_fixed_terms_draft
from .payroll_terms_models import PayrollFixedTermsDraft
from .period_views import PeriodScope
from .selectors import payment_business


NO_STORE = {"Cache-Control": "private, no-store"}


class PayrollFixedTermsScope(PeriodScope):
    member = serializers.IntegerField(min_value=1, max_value=9223372036854775807)


class PayrollFixedTermsList(PayrollFixedTermsScope):
    before = serializers.IntegerField(min_value=1, max_value=2147483647, required=False)


class PayrollFixedTermsInput(PayrollFixedTermsScope):
    expected_revision = serializers.IntegerField(min_value=0, max_value=2147483646)
    fixed_amount = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0"))
    basis = serializers.ChoiceField(PayrollFixedTermsDraft.Bases.values)
    effective_on = serializers.DateField()
    reason = serializers.CharField(max_length=300)


class PayrollFixedTermsUnavailable(APIException):
    status_code = 503
    default_detail = "Payroll drafts require storage setup."


@api_view(["GET", "POST"])
@permission_classes([IsAuthenticated])
def payroll_fixed_terms_view(request):
    reading = request.method == "GET"
    form = (PayrollFixedTermsList if reading else PayrollFixedTermsInput)(
        data=request.query_params if reading else request.data,
    )
    form.is_valid(raise_exception=True)
    data = dict(form.validated_data)
    business = payment_business(request.user, data.pop("business"), Actions.MANAGE)
    if business.currency != "KZT" or not user_is_business_owner(request.user, business):
        raise PermissionDenied("Business owner access and KZT are required.")
    member = employee_terms_member(business, data.pop("member"))
    available = PayrollFixedTermsDraft._meta.db_table in connection.introspection.table_names()
    if reading:
        member_data = {"member": member.pk, "name": member.user.full_name or member.user.username,
                       "role": member.role, "currency": business.currency, "can_edit": member.is_active and available}
        history = fixed_terms_history(business, member.pk, **data) if available else {"items": [], "next": None}
        return Response({"state": "ready" if available else "setup_required"} | member_data | history, headers=NO_STORE)
    if not available:
        raise PayrollFixedTermsUnavailable()
    if not member.is_active:
        raise InvalidTransition("The team membership is no longer active.")
    key = request.headers.get("Idempotency-Key")
    if not key:
        raise ValidationError({"idempotency_key": "This header is required."})
    payload = data | {"member_number": member.pk}
    result = run_idempotent_crm_command(
        actor=request.user, business=business, action="payroll.fixed_terms.save_draft", idempotency_key=key, payload=payload,
        operation=lambda: save_fixed_terms_draft(request.user, business, **payload),
    )
    return Response(result.data, status=result.status_code, headers=NO_STORE)
