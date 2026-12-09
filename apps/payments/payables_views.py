import csv
from decimal import Decimal

from django.http import HttpResponse
from rest_framework import serializers
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.core.audit import write_audit_log
from apps.core.models import AuditLog

from .finance_accounts import account_business
from .payables_preview import supplier_exposure
from .period_views import PeriodScope


NO_STORE = {"Cache-Control": "private, no-store"}


class PayablesPreviewInput(PeriodScope):
    ordered_quantity = serializers.DecimalField(max_digits=12, decimal_places=3, min_value=Decimal("0.001"))
    received_quantity = serializers.DecimalField(max_digits=12, decimal_places=3, min_value=Decimal("0"),
                                                 allow_null=True, required=False)
    requested_quantity = serializers.DecimalField(max_digits=12, decimal_places=3, min_value=Decimal("0"),
                                                  allow_null=True, required=False)
    contract_amount = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0"),
                                               allow_null=True, required=False)
    accepted_amount = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0"),
                                               allow_null=True, required=False)
    paid_amount = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0"),
                                           allow_null=True, required=False)
    applied_amount = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0"),
                                               allow_null=True, required=False)

    def validate(self, data):
        ordered, received, requested = data["ordered_quantity"], data.get("received_quantity"), data.get("requested_quantity")
        if received is not None and received > ordered:
            raise ValidationError({"received_quantity": "Received quantity exceeds the contract quantity."})
        if requested is not None and requested > ordered - (received or Decimal("0")):
            raise ValidationError({"requested_quantity": "Requested quantity exceeds the remaining contract quantity."})
        applied = data.get("applied_amount")
        if applied is not None and any(data.get(key) is not None and applied > data[key] for key in ("paid_amount", "accepted_amount")):
            raise ValidationError({"applied_amount": "Applied amount exceeds the payment or accepted invoice amount."})
        return data


def _calculate(request):
    form = PayablesPreviewInput(data=request.data)
    form.is_valid(raise_exception=True)
    data = dict(form.validated_data)
    business = account_business(request.user, data.pop("business"))
    amounts = supplier_exposure(**data)
    result = {field: format(value, "f") if value is not None else None for field, value in amounts.items()}
    return business, {"state": "preview", "currency": business.currency} | result


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def payables_preview(request):
    _, result = _calculate(request)
    return Response(result, headers=NO_STORE)


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def payables_preview_csv(request):
    business, result = _calculate(request)
    response = HttpResponse(content_type="text/csv; charset=utf-8", headers=NO_STORE)
    response["Content-Disposition"] = 'attachment; filename="supplier-payables-preview.csv"'
    writer = csv.DictWriter(response, fieldnames=list(result))
    writer.writeheader()
    writer.writerow(result)
    write_audit_log(request, AuditLog.Actions.CREATE, business, business=business,
                    metadata={"kind": "export", "entity_type": "supplier_payables_preview", "count": 1})
    return response
