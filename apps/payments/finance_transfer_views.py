from decimal import Decimal

from rest_framework import serializers, viewsets
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.businesses.access import Actions, Resources, can
from apps.businesses.models import RolePermission
from apps.core.domain_errors import InvalidTransition
from apps.core.idempotency import run_idempotent_crm_command
from apps.procurement.views import StrictSerializer

from . import finance_transfers
from .finance_accounts import account_business
from .period_views import PeriodScope


NO_STORE = {"Cache-Control": "private, no-store"}
MAX_ID = 9223372036854775807


class TransferDraftScope(PeriodScope):
    before = serializers.IntegerField(min_value=1, max_value=MAX_ID, required=False)


class AccountReference(StrictSerializer):
    type = serializers.ChoiceField(choices=("cash", "account"))
    id = serializers.IntegerField(min_value=1, max_value=MAX_ID)


class TransferDraftInput(PeriodScope):
    source = AccountReference()
    destination = AccountReference()
    amount = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0.01"))
    transfer_date = serializers.DateField()
    reason = serializers.CharField(max_length=300)


class FinanceTransferDraftViewSet(viewsets.GenericViewSet):
    permission_classes = [IsAuthenticated]

    def list(self, request):
        form = TransferDraftScope(data=request.query_params)
        form.is_valid(raise_exception=True)
        actor = request.user
        business = account_business(actor, form.validated_data["business"])
        if not finance_transfers.available():
            return Response({"state": "setup_required", "items": [], "next": None, "can_manage": False}, headers=NO_STORE)
        can_manage = can(actor, business, Resources.PAYMENTS, Actions.MANAGE).scope == RolePermission.Scopes.BUSINESS
        rows = finance_transfers.drafts(actor, business, form.validated_data.get("before"))
        return Response(rows | {"state": "ready", "can_manage": can_manage}, headers=NO_STORE)

    def create(self, request):
        form = TransferDraftInput(data=request.data)
        form.is_valid(raise_exception=True)
        data = dict(form.validated_data)
        actor = request.user
        business = account_business(actor, data.pop("business"), write=True)
        if not finance_transfers.available():
            raise InvalidTransition("Install the finance transfer draft schema.")
        key = request.headers.get("Idempotency-Key", "").strip()
        if not key:
            raise ValidationError({"idempotency_key": "This header is required."})
        finance_transfers.transfer_accounts(actor, business, data["source"], data["destination"])
        result = run_idempotent_crm_command(actor=actor, business=business, action="finance_transfer_draft.create",
            idempotency_key=key, payload=data, operation=lambda: finance_transfers.create_draft(actor, business, **data))
        return Response(result.data, status=result.status_code, headers=NO_STORE)
