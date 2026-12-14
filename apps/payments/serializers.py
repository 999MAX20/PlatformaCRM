from decimal import Decimal

from rest_framework import serializers
from rest_framework.exceptions import PermissionDenied

from apps.businesses.access import Actions, Resources, can, can_view_sensitive_field
from apps.businesses.capabilities import resource_is_enabled
from apps.core.domain_errors import ModuleDisabled
from .models import Payment


class PaymentWriteSerializer(serializers.Serializer):
    business = serializers.IntegerField(min_value=1)
    submission_id = serializers.UUIDField()
    client = serializers.IntegerField(min_value=1, required=False)
    deal = serializers.IntegerField(min_value=1, required=False, allow_null=True)
    appointment = serializers.IntegerField(min_value=1, required=False, allow_null=True)
    plan = serializers.IntegerField(min_value=1, required=False)
    expected_revision = serializers.IntegerField(min_value=1, required=False)
    refund_plan = serializers.IntegerField(min_value=1, required=False)
    original = serializers.IntegerField(min_value=1, required=False)
    amount = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0.01"))
    currency = serializers.CharField(max_length=8, required=False)
    occurred_at = serializers.DateTimeField()
    method = serializers.ChoiceField(choices=Payment.Methods.choices)
    note = serializers.CharField(max_length=1000, required=False, allow_blank=True)
    reason = serializers.CharField(max_length=500, required=False, allow_blank=True)
    preparation_token = serializers.UUIDField(required=False)
    expected_visit_debt = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0.01"), required=False)
    advance_branch = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)

    def validate(self, attrs):
        if attrs.get("original"):
            if any(attrs.get(field) for field in ("client", "deal", "appointment", "currency", "plan")):
                raise serializers.ValidationError({"original": "Refund context is inherited from the receipt."})
            if not attrs.get("reason"):
                raise serializers.ValidationError({"reason": "A refund reason is required."})
        elif not attrs.get("client") or not attrs.get("currency"):
            raise serializers.ValidationError({"client": "Client and currency are required."})
        if not attrs.get("original") and attrs.get("refund_plan"):
            raise serializers.ValidationError({"refund_plan": "Only refunds accept a source plan."})
        if attrs.get("plan") and not attrs.get("expected_revision"):
            raise serializers.ValidationError({"expected_revision": "Review current plan terms."})
        if attrs.get("preparation_token") and (not attrs.get("appointment") or attrs.get("original") or attrs.get("plan")):
            raise serializers.ValidationError({"preparation_token": "Use this preparation for a visit receipt."})
        if "expected_visit_debt" in attrs and (not attrs.get("appointment") or any(
            attrs.get(field) for field in ("original", "plan", "deal", "preparation_token")
        )):
            raise serializers.ValidationError({"appointment": "Select a standalone visit for debt repayment."})
        if "advance_branch" in attrs and any(attrs.get(field) for field in ("original", "plan", "deal", "appointment")):
            raise serializers.ValidationError({"advance_branch": "A patient advance is recorded without a visit, deal or plan."})
        return attrs


class PaymentQuerySerializer(serializers.Serializer):
    client = serializers.IntegerField(min_value=1, required=False)
    appointment = serializers.IntegerField(min_value=1, required=False)
    payment = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)
    kind = serializers.ChoiceField(choices=Payment.Kinds.choices, required=False, allow_blank=True)
    method = serializers.ChoiceField(choices=Payment.Methods.choices, required=False, allow_blank=True)
    start = serializers.DateField(required=False)
    end = serializers.DateField(required=False)
    q = serializers.CharField(max_length=200, required=False, allow_blank=True)

    def validate(self, attrs):
        start, end = attrs.get("start"), attrs.get("end")
        for field, day in (("start", start), ("end", end)):
            if day is not None and not 2 <= day.year <= 9998:
                raise serializers.ValidationError({field: "Use a year between 0002 and 9998."})
        if start and end and start > end:
            raise serializers.ValidationError({"end": "End date must be on or after start date."})
        return attrs


class MixedReceiptLineSerializer(serializers.Serializer):
    amount = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0.01"))
    method = serializers.ChoiceField(choices=Payment.Methods.choices)


class MixedReceiptSerializer(serializers.Serializer):
    business = serializers.IntegerField(min_value=1)
    client = serializers.IntegerField(min_value=1)
    appointment = serializers.IntegerField(min_value=1, required=False)
    plan = serializers.IntegerField(min_value=1, required=False)
    expected_revision = serializers.IntegerField(min_value=1, required=False)
    submission_id = serializers.UUIDField()
    currency = serializers.CharField(max_length=8)
    occurred_at = serializers.DateTimeField()
    note = serializers.CharField(max_length=1000, allow_blank=True, default="")
    payments = MixedReceiptLineSerializer(many=True, min_length=2, max_length=4)

    def validate(self, attrs):
        if not attrs.get("plan") and not attrs.get("appointment"):
            raise serializers.ValidationError({"appointment": "Select a visit or a payment plan."})
        if bool(attrs.get("plan")) != bool(attrs.get("expected_revision")):
            raise serializers.ValidationError({"expected_revision": "A plan must use its current revision."})
        return attrs


class VisitCalculationQuerySerializer(serializers.Serializer):
    business = serializers.IntegerField(min_value=1, source="business_id")
    appointment = serializers.IntegerField(min_value=1, source="appointment_id")


class PreliminaryReceiptQuerySerializer(VisitCalculationQuerySerializer):
    language = serializers.ChoiceField(choices=("ru", "kk", "en"), default="ru")


class PatientReconciliationQuerySerializer(serializers.Serializer):
    business = serializers.IntegerField(min_value=1, source="business_id")
    client = serializers.IntegerField(min_value=1, source="client_id")
    start = serializers.DateField()
    end = serializers.DateField()
    language = serializers.ChoiceField(choices=("ru", "kk", "en"), default="ru")


class VisitCalculationAmountSerializer(serializers.Serializer):
    procedure_id = serializers.UUIDField()
    amount = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0.00"))


class VisitCalculationConfirmSerializer(VisitCalculationQuerySerializer):
    source_version = serializers.IntegerField(min_value=1)
    amounts = VisitCalculationAmountSerializer(many=True, allow_empty=False, max_length=100)
    consent = serializers.BooleanField()
    reason = serializers.CharField(required=False, allow_blank=True, max_length=500)


class PaymentOptionQuerySerializer(serializers.Serializer):
    kind = serializers.ChoiceField(choices=["client", "deal", "appointment"])
    client = serializers.IntegerField(min_value=1, required=False)
    q = serializers.CharField(max_length=200, required=False, allow_blank=True)
    completed_only = serializers.BooleanField(required=False, default=False)

    def validate(self, attrs):
        if attrs["kind"] != "client" and not attrs.get("client"):
            raise serializers.ValidationError({"client": "Select a client first."})
        return attrs


class PaymentSerializer(serializers.ModelSerializer):
    client_name = serializers.CharField(source="client.full_name", read_only=True)
    actor_name = serializers.SerializerMethodField()
    remaining_amount = serializers.SerializerMethodField()
    can_refund = serializers.SerializerMethodField()
    link = serializers.SerializerMethodField()
    remainder_review = serializers.SerializerMethodField()

    class Meta:
        model = Payment
        fields = ["id", "business", "client", "client_name", "kind", "original", "amount",
                  "currency", "refunded_amount", "remaining_amount", "occurred_at", "method",
                  "source", "note", "reason", "created_at", "actor_name", "can_refund", "link", "advance_branch",
                  "remainder_review"]
        read_only_fields = fields

    def get_actor_name(self, obj):
        return obj.created_by.full_name or obj.created_by.get_full_name() or obj.created_by.username if obj.created_by else ""

    def get_remaining_amount(self, obj):
        from .plan_balances import refundable, source_balance, receipt_plan
        plan = receipt_plan(obj)
        amount = source_balance(plan, obj) if plan else refundable(obj)
        return str(amount) if obj.kind == "receipt" else "0.00"

    def get_can_refund(self, obj):
        from .plan_balances import receipt_plan
        plan = receipt_plan(obj)
        if plan:
            from .plan_balances import assert_plan_money
            try:
                assert_plan_money(plan, self.context["request"].user, Actions.MANAGE)
            except (PermissionDenied, ModuleDisabled):
                return False
        return (obj.kind == "receipt" and obj.source == "manual" and Decimal(self.get_remaining_amount(obj)) > 0
                and can(self.context["request"].user, obj.business, Resources.PAYMENTS, Actions.REFUND, obj=obj).allowed)

    def get_link(self, obj):
        from .plan_balances import receipt_plan
        plan = receipt_plan(obj)
        if plan:
            from .plan_balances import assert_plan_money
            try:
                assert_plan_money(plan, self.context["request"].user)
            except (PermissionDenied, ModuleDisabled):
                return None
            return {"kind": "plan", "id": plan.pk}
        related, resource = (obj.deal, Resources.DEALS) if obj.deal_id else (obj.appointment, Resources.APPOINTMENTS)
        review = getattr(obj, "remainder_review", None)
        if review and not related and review.appointment.business_id == obj.business_id:
            related = review.appointment
        if not related or not resource_is_enabled(obj.business, resource):
            return None
        if not can(self.context["request"].user, obj.business, resource, Actions.VIEW, obj=related).allowed:
            return None
        return {"kind": "deal" if obj.deal_id else "appointment", "id": related.pk}

    def get_remainder_review(self, obj):
        from .plan_balances import refundable

        review = getattr(obj, "remainder_review", None)
        if not review:
            return None
        actor = self.context["request"].user
        if not can_view_sensitive_field(actor, obj.business, Resources.PAYMENTS, "amount"):
            return None
        amount = refundable(obj)
        state = "resolved" if amount <= 0 else "accepted" if review.accepted_at else "pending"
        return {"state": state, "balance": format(amount, ".2f"),
                "can_keep": state == "pending" and can(actor, obj.business, Resources.PAYMENTS, Actions.MANAGE, obj=obj).allowed}
