from decimal import Decimal

from django.shortcuts import get_object_or_404
from rest_framework import serializers, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.branches.access import accessible_branches
from apps.businesses.access import Actions, Resources, can
from apps.core.idempotency import run_idempotent_crm_command
from apps.procurement.views import StrictSerializer

from . import cash_shifts
from .cash_models import CashShift


class CashScope(StrictSerializer):
    business = serializers.IntegerField(min_value=1, max_value=9223372036854775807)


class CashListScope(CashScope):
    branch_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)
    register_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)
    state = serializers.ChoiceField(CashShift.States.values, required=False)
    opened_from = serializers.DateField(required=False)
    opened_to = serializers.DateField(required=False)

    def validate(self, data):
        start, end = data.get("opened_from"), data.get("opened_to")
        for field, day in (("opened_from", start), ("opened_to", end)):
            if day is not None and not 2 <= day.year <= 9998:
                raise ValidationError({field: "Use a year between 0002 and 9998."})
        if start and end and start > end:
            raise ValidationError({"opened_to": "Choose an end date on or after the start."})
        return data


class RegisterInput(CashScope):
    branch_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807)
    name = serializers.CharField(max_length=100)


class OpenShiftInput(CashScope):
    register_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807)
    opening_amount = serializers.DecimalField(min_value=Decimal(0), max_digits=14, decimal_places=2)


class ShiftRevision(CashScope):
    revision = serializers.IntegerField(min_value=1)


class CashLinkInput(ShiftRevision):
    payment_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807)


class CashCountInput(ShiftRevision):
    counted_amount = serializers.DecimalField(min_value=Decimal(0), max_digits=14, decimal_places=2)
    reason = serializers.CharField(max_length=300, allow_blank=True, default="")


class CashShiftViewSet(viewsets.GenericViewSet):
    permission_classes = [IsAuthenticated]
    lookup_value_regex = "[0-9]+"

    def context(self, serializer=CashScope, permission=Actions.VIEW):
        form = serializer(data=self.request.query_params if self.request.method == "GET" else self.request.data)
        form.is_valid(raise_exception=True)
        data = dict(form.validated_data)
        actor = self.request.user
        return actor, cash_shifts.cash_business(actor, data.pop("business"), permission), data

    def command(self, actor, business, name, data, operation):
        key = self.request.headers.get("Idempotency-Key")
        if not key:
            raise ValidationError({"idempotency_key": "This header is required."})
        result = run_idempotent_crm_command(actor=actor, business=business, action=f"cash.{name}", idempotency_key=key,
            payload=data, operation=lambda: operation(actor=actor, business=business, **data))
        return Response(result.data, status=result.status_code, headers={"Cache-Control": "private, no-store"})

    def list(self, request):
        actor, business, filters = self.context(CashListScope)
        branches = list(accessible_branches(actor, business).order_by("name", "pk"))
        active_branches = {branch.pk for branch in branches if branch.is_active and branch.archived_at is None}
        registers = list(cash_shifts.registers_with_availability(actor, business))
        branch_id = filters.get("branch_id")
        register_id = filters.get("register_id")
        if branch_id is not None and not any(branch.pk == branch_id for branch in branches):
            raise ValidationError({"branch_id": "Select an available branch."})
        if register_id is not None and not any(register.pk == register_id
                and branch_id in (None, register.branch_id) for register in registers):
            raise ValidationError({"register_id": "Select a register available in this selection."})
        shifts = cash_shifts.recent_shifts(actor, business, **filters)
        return Response({
            "registers": [cash_shifts.register_data(register) for register in registers],
            "shifts": [cash_shifts.shift_data(shift) for shift in shifts],
            "branches": [{"id": branch.pk, "name": branch.name} for branch in branches if branch.pk in active_branches],
            "history_branches": [{"id": branch.pk, "name": branch.name} for branch in branches],
            "available_register_ids": [register.pk for register in registers
                                       if register.branch_id in active_branches and not register.occupied],
            "can_operate": can(actor, business, Resources.PAYMENTS, Actions.CREATE).scope == "business",
            "can_manage": can(actor, business, Resources.PAYMENTS, Actions.MANAGE).scope == "business",
        }, headers={"Cache-Control": "private, no-store"})

    def retrieve(self, request, pk=None):
        actor, business, _ = self.context()
        shift = get_object_or_404(cash_shifts.shifts_for(actor, business), pk=pk)
        candidates = cash_shifts.candidate_payments(actor, business, shift).values("id", "kind", "amount", "occurred_at")
        return Response(cash_shifts.shift_data(shift) | {
            "candidate_payments": [{**row, "amount": str(row["amount"])} for row in candidates[:50]]
            if shift.state == CashShift.States.OPEN else [],
        }, headers={"Cache-Control": "private, no-store"})

    @action(detail=False, methods=["post"])
    def register(self, request):
        actor, business, data = self.context(RegisterInput, Actions.MANAGE)
        get_object_or_404(accessible_branches(actor, business, active_only=True), pk=data["branch_id"])
        return self.command(actor, business, "register", data, cash_shifts.create_register)

    def create(self, request):
        actor, business, data = self.context(OpenShiftInput, Actions.CREATE)
        get_object_or_404(cash_shifts.registers_for(actor, business), pk=data["register_id"])
        return self.command(actor, business, "open", data, cash_shifts.open_shift)

    def shift_command(self, pk, name, serializer, permission, operation):
        actor, business, data = self.context(serializer, permission)
        shift = get_object_or_404(cash_shifts.shifts_for(actor, business), pk=pk)
        return self.command(actor, business, name, data | {"shift_id": shift.pk}, operation)

    @action(detail=True, methods=["post"], url_path="link")
    def link(self, request, pk=None):
        return self.shift_command(pk, "link", CashLinkInput, Actions.CREATE, cash_shifts.link_payment)

    @action(detail=True, methods=["post"], url_path="count")
    def count(self, request, pk=None):
        return self.shift_command(pk, "count", CashCountInput, Actions.CREATE, cash_shifts.count_shift)

    @action(detail=True, methods=["post"], url_path="confirm")
    def confirm(self, request, pk=None):
        return self.shift_command(pk, "confirm", ShiftRevision, Actions.MANAGE, cash_shifts.confirm_discrepancy)
