from decimal import Decimal

from django.shortcuts import get_object_or_404
from rest_framework import serializers, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.businesses.access import Actions

from . import stock, stock_transfers
from .stock_models import StockMaterial
from .stock_views import BranchScope, validated


MAX_ID = 9223372036854775807
NO_STORE = {"Cache-Control": "private, no-store"}


class TransferHistory(BranchScope):
    before = serializers.IntegerField(min_value=1, max_value=MAX_ID, required=False)
    state = serializers.ChoiceField(("in_transit", "received"), required=False)


class TransferMaterial(BranchScope):
    material = serializers.IntegerField(min_value=1, max_value=MAX_ID)


class TransferLots(TransferMaterial):
    after = serializers.IntegerField(min_value=0, max_value=MAX_ID, default=0)


class DispatchInput(BranchScope):
    destination = serializers.IntegerField(min_value=1, max_value=MAX_ID)
    receipt = serializers.IntegerField(min_value=1, max_value=MAX_ID)
    revision = serializers.IntegerField(min_value=1, max_value=MAX_ID)
    quantity = serializers.DecimalField(max_digits=12, decimal_places=3, min_value=Decimal("0.001"))
    reason = serializers.CharField(max_length=250)


class ReceiveInput(BranchScope):
    physically_confirmed = serializers.BooleanField()
    quantity = serializers.DecimalField(max_digits=12, decimal_places=3, min_value=Decimal("0.001"), required=False)
    expected_received = serializers.DecimalField(max_digits=12, decimal_places=3, min_value=Decimal("0.000"),
                                                 required=False)

    def validate(self, data):
        if ("quantity" in data) != ("expected_received" in data):
            raise ValidationError("Supply both the accepted quantity and the last confirmed quantity.")
        return data


class StockTransferViewSet(viewsets.GenericViewSet):
    permission_classes = [IsAuthenticated]
    lookup_value_regex = r"[1-9][0-9]{0,18}"

    def scope(self, serializer):
        reading = self.request.method == "GET"
        data = validated(serializer, self.request.query_params if reading else self.request.data)
        actor = self.request.user
        business = stock.stock_business(actor, data["business"])
        stock.assert_catalog(actor, business, Actions.VIEW if reading else Actions.UPDATE)
        branch = stock.branch_for(actor, business, data["branch"])
        return actor, business, branch, data

    def command(self, business, branch, name, data, operation):
        actor = self.request.user
        result = stock.idempotent_stock_command(actor=actor, business=business, action=name,
            key=self.request.headers.get("Idempotency-Key"), payload=data, operation=operation)
        rows = stock_transfers.transfers_for(actor, business, branch)
        if stock_transfers.partial_receipts_available():
            rows = stock_transfers.with_received_parts(rows)
        row = get_object_or_404(rows, pk=result.data["id"])
        return Response(stock_transfers.transfer_item(row), status=result.status_code, headers=NO_STORE)

    def list(self, request):
        actor, business, branch, data = self.scope(TransferHistory)
        ready = stock_transfers.available()
        if not ready:
            return Response({"state": "setup_required", "items": [], "next": None, "can_manage": False}, headers=NO_STORE)
        rows = stock_transfers.transfers_for(actor, business, branch)
        if data.get("before") is not None:
            rows = rows.filter(pk__lt=data["before"])
        if "state" in data:
            rows = rows.filter(received__isnull=data["state"] == "in_transit")
        partial_available = stock_transfers.partial_receipts_available()
        if partial_available:
            rows = stock_transfers.with_received_parts(rows)
        can_manage = (stock.catalog_allowed(actor, business, Actions.UPDATE) and stock.receipt_details_enabled(business)
                      and not stock.external_authority_enabled(business))
        return Response(stock.page(rows, stock_transfers.transfer_item) | {
            "state": "ready", "can_manage": can_manage, "partial_receipts_available": partial_available,
        }, headers=NO_STORE)

    @action(detail=False, methods=["get"])
    def lots(self, request):
        actor, business, branch, data = self.scope(TransferLots)
        stock_transfers.assert_can_move(actor, business)
        stock.assert_internal_authority(business)
        material = get_object_or_404(StockMaterial, pk=data["material"], business=business)
        return Response(stock_transfers.lots_for_dispatch(business, branch, material, data["after"]), headers=NO_STORE)

    @action(detail=False, methods=["get"])
    def suggestions(self, request):
        actor, business, branch, data = self.scope(TransferMaterial)
        material = get_object_or_404(StockMaterial, pk=data["material"], business=business)
        return Response(stock_transfers.transfer_suggestions(actor, business, branch, material), headers=NO_STORE)

    def create(self, request):
        actor, business, branch, data = self.scope(DispatchInput)
        stock_transfers.assert_can_move(actor, business)
        stock.assert_internal_authority(business)
        destination = stock.branch_for(actor, business, data["destination"])
        if branch.pk == destination.pk:
            raise ValidationError({"destination": "Choose a different destination branch."})
        return self.command(business, branch, "transfer_dispatch", data, lambda: stock_transfers.dispatch(
            actor, business, origin=branch, destination=destination, receipt=data["receipt"], revision=data["revision"],
            quantity=data["quantity"], reason=data["reason"],
        ))

    @action(detail=True, methods=["post"])
    def receive(self, request, pk=None):
        actor, business, branch, data = self.scope(ReceiveInput)
        stock_transfers.assert_can_move(actor, business)
        stock.assert_internal_authority(business)
        identifier = int(pk)
        if identifier > MAX_ID:
            raise ValidationError({"transfer": "Select a valid transfer."})
        scope = data | {"transfer": identifier}
        return self.command(business, branch, "transfer_receive", scope, lambda: stock_transfers.receive(
            actor, business, destination=branch, transfer_id=identifier, physically_confirmed=data["physically_confirmed"],
            quantity=data.get("quantity"), expected_received=data.get("expected_received"),
        ))
