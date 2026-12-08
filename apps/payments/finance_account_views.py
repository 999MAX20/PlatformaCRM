from rest_framework import serializers, viewsets
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.core.idempotency import run_idempotent_crm_command

from . import finance_accounts
from .finance_account_models import FinanceAccount
from .period_views import PeriodScope


MAX_ID = 9223372036854775807
NO_STORE = {"Cache-Control": "private, no-store"}


class AccountDirectoryScope(PeriodScope):
    kind = serializers.ChoiceField(choices=("cash", *FinanceAccount.Kinds.values), required=False)
    branch = serializers.IntegerField(min_value=1, max_value=MAX_ID, required=False)
    cursor_type = serializers.ChoiceField(choices=("cash", "account"), required=False)
    after = serializers.IntegerField(min_value=1, max_value=MAX_ID, required=False)

    def validate(self, data):
        cursor_type, after = data.pop("cursor_type", None), data.pop("after", None)
        if (cursor_type is None) != (after is None):
            raise ValidationError({"after": "Specify both pagination fields."})
        if cursor_type is not None:
            data["cursor"] = (cursor_type, after)
        return data


class AccountCreateScope(PeriodScope):
    name = serializers.CharField(max_length=120)
    kind = serializers.ChoiceField(FinanceAccount.Kinds.values)
    branch = serializers.IntegerField(min_value=1, max_value=MAX_ID, required=False, allow_null=True)


class FinanceAccountViewSet(viewsets.GenericViewSet):
    permission_classes = [IsAuthenticated]

    def validate_scope(self, form, *, write=False):
        form.is_valid(raise_exception=True)
        data = dict(form.validated_data)
        actor = self.request.user
        return actor, finance_accounts.account_business(actor, data.pop("business"), write=write), data

    def list(self, request):
        actor, business, data = self.validate_scope(AccountDirectoryScope(data=request.query_params))
        return Response(finance_accounts.directory(actor, business, **data), headers=NO_STORE)

    def create(self, request):
        actor, business, data = self.validate_scope(AccountCreateScope(data=request.data), write=True)
        key = request.headers.get("Idempotency-Key")
        if not key:
            raise ValidationError({"idempotency_key": "This header is required."})
        result = run_idempotent_crm_command(actor=actor, business=business, action="finance_account.create",
            idempotency_key=key, payload=data, operation=lambda: finance_accounts.create_account(actor, business, **data))
        return Response(result.data, status=result.status_code, headers=NO_STORE)
