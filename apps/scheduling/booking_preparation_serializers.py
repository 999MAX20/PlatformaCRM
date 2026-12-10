from decimal import Decimal

from rest_framework import serializers

from apps.payments.models import Payment


class PaymentPreparationInput(serializers.Serializer):
    amount = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0.01"), allow_null=True)
    method = serializers.ChoiceField(choices=Payment.Methods.values)
    note = serializers.CharField(max_length=1000, allow_blank=True)


class MaterialPreparationInput(serializers.Serializer):
    material = serializers.IntegerField(min_value=1)
    quantity = serializers.DecimalField(max_digits=12, decimal_places=3, min_value=Decimal("0.001"), allow_null=True)


class StockPreparationInput(serializers.Serializer):
    branch = serializers.IntegerField(min_value=1)
    lines = MaterialPreparationInput(many=True, min_length=1, max_length=50)
    kit_version = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)


class BookingPreparationInput(serializers.Serializer):
    payment = PaymentPreparationInput(required=False)
    materials = StockPreparationInput(required=False)
    template = serializers.IntegerField(min_value=1, required=False)

    def to_internal_value(self, data):
        attrs = super().to_internal_value(data)
        if set(data) != set(attrs):
            raise serializers.ValidationError("Unknown booking preparation field.")
        return attrs


class DiscardBookingPreparationInput(serializers.Serializer):
    token = serializers.UUIDField()


class BookingPreparationAccessInput(serializers.Serializer):
    business = serializers.IntegerField(min_value=1)


class BookingTemplateListInput(BookingPreparationAccessInput):
    branch = serializers.IntegerField(min_value=1)
    before_id = serializers.IntegerField(min_value=1, required=False)
