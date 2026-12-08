from datetime import date

from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from .models import WaitlistOffer
from .waitlist import (add_to_waitlist, book_waitlist_opening, close_waitlist_item, list_openings, list_waitlist,
                       offer_payload, propose_opening, queue_entry, record_waitlist_consent)


class BusinessInput(serializers.Serializer):
    business_id = serializers.IntegerField(min_value=1)


class QueueInput(BusinessInput):
    before = serializers.IntegerField(min_value=1, required=False)


class OpeningInput(BusinessInput):
    day = serializers.DateField()

    def validate_day(self, value):
        if value == date.max:
            raise serializers.ValidationError("Select an earlier date.")
        return value


class AddInput(BusinessInput):
    branch = serializers.IntegerField(min_value=1)
    client = serializers.IntegerField(min_value=1)
    service = serializers.IntegerField(min_value=1)
    resource = serializers.IntegerField(min_value=1, required=False, allow_null=True, default=None)
    from_date = serializers.DateField()
    to_date = serializers.DateField()
    from_time = serializers.TimeField(required=False, allow_null=True, default=None)
    to_time = serializers.TimeField(required=False, allow_null=True, default=None)

    def validate(self, attrs):
        if attrs["from_date"] > attrs["to_date"]:
            raise serializers.ValidationError({"to_date": "The ending date must follow the starting date."})
        start, end = attrs["from_time"], attrs["to_time"]
        if (start is None) != (end is None) or (start is not None and start >= end):
            raise serializers.ValidationError({"to_time": "Select both times in increasing order."})
        return attrs


class OfferInput(BusinessInput):
    entry_id = serializers.IntegerField(min_value=1)
    slot_id = serializers.IntegerField(min_value=1)
    source_appointment_id = serializers.IntegerField(min_value=1, required=False, allow_null=True, default=None)
    source_updated_at = serializers.DateTimeField(required=False, allow_null=True, default=None)

    def validate(self, attrs):
        if (attrs["source_appointment_id"] is None) != (attrs["source_updated_at"] is None):
            raise serializers.ValidationError("Provide both the current appointment and its version.")
        return attrs


class ConsentInput(BusinessInput):
    channel = serializers.ChoiceField(choices=WaitlistOffer.Channels.choices)
    patient_agreed = serializers.BooleanField()

    def validate_patient_agreed(self, value):
        if value is not True:
            raise serializers.ValidationError("Confirm that the patient agreed to the proposed time.")
        return value


class WaitlistViewSet(viewsets.ViewSet):
    permission_classes = [IsAuthenticated]
    lookup_value_regex = r"[0-9]+"

    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        response["Cache-Control"] = "no-store, private"
        return response

    def _values(self, serializer, data):
        form = serializer(data=data)
        form.is_valid(raise_exception=True)
        return form.validated_data

    def list(self, request):
        return Response(list_waitlist(request.user, **self._values(QueueInput, request.query_params)))

    def create(self, request):
        item, created = add_to_waitlist(request.user, **self._values(AddInput, request.data))
        return Response(queue_entry(item), status=status.HTTP_201_CREATED if created else status.HTTP_200_OK)

    @action(detail=False, methods=["get"])
    def openings(self, request):
        return Response({"items": list_openings(request.user, **self._values(OpeningInput, request.query_params))})

    @action(detail=False, methods=["post"])
    def propose(self, request):
        return Response(offer_payload(propose_opening(request.user, **self._values(OfferInput, request.data))))

    @action(detail=True, methods=["post"])
    def consent(self, request, pk=None):
        values = self._values(ConsentInput, request.data)
        return Response(offer_payload(record_waitlist_consent(request.user, values["business_id"], int(pk), values["channel"])))

    @action(detail=True, methods=["post"])
    def book(self, request, pk=None):
        appointment = book_waitlist_opening(request.user, offer_id=int(pk), **self._values(BusinessInput, request.data))
        return Response({"appointment_id": appointment.pk})

    @action(detail=True, methods=["post"], url_path="close-offer")
    def close_offer(self, request, pk=None):
        close_waitlist_item(request.user, offer_id=int(pk), **self._values(BusinessInput, request.data))
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=["post"], url_path="close-entry")
    def close_entry(self, request, pk=None):
        close_waitlist_item(request.user, entry_id=int(pk), **self._values(BusinessInput, request.data))
        return Response(status=status.HTTP_204_NO_CONTENT)
