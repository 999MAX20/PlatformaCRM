from decimal import Decimal

from rest_framework import serializers, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.businesses.access import Actions, Resources, can
from apps.businesses.models import RolePermission
from apps.core.idempotency import run_idempotent_crm_command

from . import finance_expenses
from .finance_accounts import account_business, visible_branches
from .period_views import PeriodScope


NO_STORE = {"Cache-Control": "private, no-store"}
MAX_ID = 9223372036854775807


class ExpenseOptions(PeriodScope):
    branch = serializers.IntegerField(min_value=1, max_value=MAX_ID)


class DraftScope(PeriodScope):
    branch = serializers.IntegerField(min_value=1, max_value=MAX_ID, required=False)
    before = serializers.IntegerField(min_value=1, max_value=MAX_ID, required=False)
    expense = serializers.IntegerField(min_value=1, max_value=MAX_ID, required=False)


class CategoryInput(PeriodScope):
    name = serializers.CharField(max_length=120)


class ExpenseDraftInput(ExpenseOptions):
    title = serializers.CharField(max_length=160)
    category = serializers.IntegerField(min_value=1, max_value=MAX_ID)
    cash = serializers.IntegerField(min_value=1, max_value=MAX_ID, allow_null=True, required=False)
    account = serializers.IntegerField(min_value=1, max_value=MAX_ID, allow_null=True, required=False)
    amount = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0.01"))
    source_date = serializers.DateField()
    evidence = serializers.CharField(max_length=300)

    def validate(self, data):
        if (data.get("cash") is None) == (data.get("account") is None):
            raise ValidationError({"account": "Select one account or one cash register."})
        return data


class CashExpenseScope(PeriodScope):
    shift = serializers.IntegerField(min_value=1, max_value=MAX_ID)


class CashExpenseInput(CashExpenseScope):
    revision = serializers.IntegerField(min_value=1, max_value=MAX_ID)
    draft = serializers.IntegerField(min_value=1, max_value=MAX_ID, required=False)
    title = serializers.CharField(max_length=160, required=False)
    category = serializers.IntegerField(min_value=1, max_value=MAX_ID, required=False)
    amount = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0.01"), required=False)
    evidence = serializers.CharField(max_length=300, required=False)

    def validate(self, data):
        fields = {"title", "category", "amount", "evidence"} & data.keys()
        if ("draft" in data and fields) or ("draft" not in data and len(fields) != 4):
            raise ValidationError("Select an existing draft or fill in all expense fields.")
        return data


class FinanceExpenseDraftViewSet(viewsets.GenericViewSet):
    permission_classes = [IsAuthenticated]

    def scope(self, serializer):
        reading = self.request.method == "GET"
        form = serializer(data=self.request.query_params if reading else self.request.data)
        form.is_valid(raise_exception=True)
        data = dict(form.validated_data)
        actor = self.request.user
        return actor, account_business(actor, data.pop("business"), write=not reading), data

    def command(self, actor, business, data, name, operation):
        key = self.request.headers.get("Idempotency-Key")
        if not key:
            raise ValidationError({"idempotency_key": "This header is required."})
        result = run_idempotent_crm_command(actor=actor, business=business, action=f"expense_draft.{name}",
            idempotency_key=key, payload=data, operation=lambda: operation(actor, business, **data))
        return Response(result.data, status=result.status_code, headers=NO_STORE)

    def list(self, request):
        actor, business, data = self.scope(DraftScope)
        branches = visible_branches(actor, business).order_by("name", "id").values("id", "name")
        can_manage = can(actor, business, Resources.PAYMENTS, Actions.MANAGE).scope == RolePermission.Scopes.BUSINESS
        return Response(finance_expenses.draft_list(actor, business, **data) | {"branches": list(branches), "can_manage": can_manage},
                        headers=NO_STORE)

    @action(detail=False, methods=["get"])
    def options(self, request):
        actor, business, data = self.scope(ExpenseOptions)
        return Response(finance_expenses.choices(actor, business, data["branch"]), headers=NO_STORE)

    @action(detail=False, methods=["post"], url_path="categories")
    def categories(self, request):
        actor, business, data = self.scope(CategoryInput)
        return self.command(actor, business, data, "category", finance_expenses.create_category)

    def create(self, request):
        actor, business, data = self.scope(ExpenseDraftInput)
        return self.command(actor, business, data, "create", finance_expenses.create_draft)

    @action(detail=False, methods=["get", "post"], url_path="cash")
    def cash(self, request):
        reading = request.method == "GET"
        form = CashExpenseScope(data=request.query_params) if reading else CashExpenseInput(data=request.data)
        form.is_valid(raise_exception=True)
        data = dict(form.validated_data)
        business, shift = finance_expenses.expense_shift(request.user, data.pop("business"), data["shift"])
        if reading:
            return Response(finance_expenses.cash_options(business, shift), headers=NO_STORE)
        return self.command(request.user, business, data, "post_cash", finance_expenses.post_cash_expense)
