from decimal import Decimal

from django.shortcuts import get_object_or_404
from rest_framework import serializers, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.branches.access import assert_all_branch_access
from apps.businesses.access import Actions, Resources, can
from apps.businesses.models import Business, RolePermission
from apps.core.idempotency import run_idempotent_crm_command

from . import programs
from .models import LoyaltyProgram, LoyaltyProgramDraft


NO_STORE = {"Cache-Control": "private, no-store"}
MAX_ID = 9223372036854775807
MAX_REVISION = 2147483647


class BusinessInput(serializers.Serializer):
    business = serializers.IntegerField(min_value=1, max_value=MAX_ID)


class ListInput(BusinessInput):
    audience = serializers.ChoiceField(LoyaltyProgram.Audiences.choices, required=False)
    before = serializers.IntegerField(min_value=1, max_value=MAX_ID, required=False)


class HistoryInput(BusinessInput):
    before = serializers.IntegerField(min_value=1, max_value=MAX_REVISION, required=False)


class TermsInput(serializers.Serializer):
    name = serializers.CharField(max_length=120)
    method = serializers.ChoiceField(LoyaltyProgramDraft.Methods.choices)
    value = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0.01"))
    starts_on = serializers.DateField(required=False, allow_null=True)
    ends_on = serializers.DateField(required=False, allow_null=True)
    budget_points = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0.01"),
                                             required=False, allow_null=True)
    evidence = serializers.CharField(max_length=300)

    def validate(self, data):
        start, end = data.get("starts_on"), data.get("ends_on")
        if start and end and end < start:
            raise ValidationError({"ends_on": "Choose an end date on or after the start date."})
        if data["method"] == LoyaltyProgramDraft.Methods.PERCENT and data["value"] > 100:
            raise ValidationError({"value": "Percentage must be between 0.01 and 100."})
        return data


class ProgramInput(BusinessInput):
    audience = serializers.ChoiceField(LoyaltyProgram.Audiences.choices)
    terms = TermsInput()


class UpdateInput(BusinessInput):
    expected_revision = serializers.IntegerField(min_value=1, max_value=MAX_REVISION - 1)
    terms = TermsInput()


class EstimateInput(BusinessInput):
    revision = serializers.IntegerField(min_value=1, max_value=MAX_REVISION)
    amount = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0.01"))
    day = serializers.DateField()


class LoyaltyProgramViewSet(viewsets.GenericViewSet):
    permission_classes = [IsAuthenticated]
    lookup_value_regex = r"[1-9][0-9]{0,18}"

    def setup_request(self, serializer, *, write=False):
        request = self.request
        form = serializer(data=request.query_params if request.method == "GET" else request.data)
        form.is_valid(raise_exception=True)
        payload = dict(form.validated_data)
        business = Business.objects.filter(pk=payload.pop("business")).first()
        if business is None:
            raise PermissionDenied("Business settings access is required.")
        actor = request.user
        scope = RolePermission.Scopes.BUSINESS
        can_write = can(actor, business, Resources.SETTINGS, Actions.UPDATE).scope == scope
        if can(actor, business, Resources.SETTINGS, Actions.VIEW).scope != scope or (write and not can_write):
            raise PermissionDenied("Business settings access is required.")
        assert_all_branch_access(actor, business)
        return actor, business, payload, can_write

    def command(self, actor, business, name, payload, operation):
        key = self.request.headers.get("Idempotency-Key")
        if not key:
            raise ValidationError({"idempotency_key": "This header is required."})
        result = run_idempotent_crm_command(actor=actor, business=business, action=f"loyalty_program.{name}",
            idempotency_key=key, payload=payload, operation=lambda: operation(actor, business, **payload))
        return Response(result.data, status=result.status_code, headers=NO_STORE)

    def list(self, request):
        _, business, data, can_write = self.setup_request(ListInput)
        rows = list(programs.latest_drafts(business, **data)[:51])
        return Response({"items": [programs.draft_data(row) for row in rows[:50]],
                         "next": rows[49].program_id if len(rows) > 50 else None,
                         "can_edit": can_write, "currency": business.currency}, headers=NO_STORE)

    def create(self, request):
        actor, business, data, _ = self.setup_request(ProgramInput, write=True)
        return self.command(actor, business, "create", data, programs.create_program)

    @action(detail=True, methods=["get", "post"])
    def drafts(self, request, pk=None):
        program_id = serializers.IntegerField(min_value=1, max_value=MAX_ID).run_validation(pk)
        if request.method == "POST":
            actor, business, data, _ = self.setup_request(UpdateInput, write=True)
            return self.command(actor, business, "revise", data | {"program_id": program_id}, programs.revise_program)
        _, business, data, _ = self.setup_request(HistoryInput)
        get_object_or_404(LoyaltyProgram, issuer=business, pk=program_id)
        rows = programs.owned_drafts(business).filter(program_id=program_id)
        if "before" in data:
            rows = rows.filter(revision__lt=data["before"])
        page = list(rows[:51])
        return Response({"items": [programs.draft_data(row) for row in page[:50]],
                         "next": page[49].revision if len(page) > 50 else None}, headers=NO_STORE)

    @action(detail=True, methods=["post"])
    def preview(self, request, pk=None):
        program_id = serializers.IntegerField(min_value=1, max_value=MAX_ID).run_validation(pk)
        _, business, data, _ = self.setup_request(EstimateInput)
        draft = get_object_or_404(programs.owned_drafts(business), program_id=program_id, revision=data.pop("revision"))
        return Response(programs.estimate(draft, **data), headers=NO_STORE)
