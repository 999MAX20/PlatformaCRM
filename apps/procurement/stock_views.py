import csv
from datetime import date
from decimal import Decimal
from io import StringIO

from django.http import HttpResponse

from rest_framework import serializers, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.businesses.access import Actions
from apps.core.audit import write_audit_log
from apps.core.csv_safety import safe_csv_cell
from apps.core.models import AuditLog

from . import stock, stock_excess, stock_kits, stock_prepared_demand, stock_receipt_expiry, stock_receipt_metadata_batch, stock_returns
from .stock_expiry import EXPIRY_STATES, EXPIRY_WINDOWS, PRICE_STATES, expiry_report
from .stock_models import StockMaterial, StockMovement
from .views import StrictSerializer


class BusinessScope(StrictSerializer):
    business = serializers.IntegerField(min_value=1)


class BranchScope(BusinessScope):
    branch = serializers.IntegerField(min_value=1)


class StockKitScope(BranchScope):
    service = serializers.IntegerField(min_value=1, max_value=9223372036854775807)


class StockKitHistoryScope(BranchScope):
    service = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)
    before = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)


class StockKitLine(StrictSerializer):
    material = serializers.IntegerField(min_value=1, max_value=9223372036854775807)
    quantity = serializers.DecimalField(max_digits=12, decimal_places=3, min_value=Decimal("0.001"))


class StockKitInput(StockKitScope):
    expected_revision = serializers.IntegerField(min_value=0, max_value=2147483646)
    name = serializers.CharField(max_length=120)
    lines = StockKitLine(many=True, min_length=1, max_length=50)

    def validate_name(self, value):
        if not value.isprintable():
            raise ValidationError("Use single-line text.")
        return value


class CatalogScope(BranchScope):
    search = serializers.CharField(max_length=128, allow_blank=True, default="")
    category = serializers.CharField(max_length=80, allow_blank=True, default="")
    after = serializers.IntegerField(min_value=0, default=0)
    purpose = serializers.ChoiceField(choices=("receipt_match",), required=False)
    label = serializers.UUIDField(required=False)
    barcode = serializers.CharField(max_length=80, allow_blank=True, required=False)
    material_ids = serializers.ListField(
        child=serializers.IntegerField(min_value=1, max_value=9223372036854775807),
        min_length=1, max_length=50, required=False,
    )

    def validate_barcode(self, value):
        if not value:
            raise serializers.ValidationError("Enter a barcode.")
        return value


class HistoryScope(BranchScope):
    before = serializers.IntegerField(min_value=1, required=False)
    receipt = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)
    movement = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)
    purchase_prices = serializers.BooleanField(default=False)
    usage_from = serializers.DateField(required=False)
    usage_through = serializers.DateField(required=False)

    def validate(self, data):
        start, end = data.get("usage_from"), data.get("usage_through")
        if start is None and end is None:
            return data
        if start in (None, date.min) or end in (None, date.max) or not 0 <= (end - start).days < 30:
            raise serializers.ValidationError({"usage_through": "Send both usage dates in a range of up to 30 days."})
        if "receipt" in data or "movement" in data or data["purchase_prices"]:
            raise serializers.ValidationError({"usage_through": "Usage history cannot be combined with these filters."})
        return data


class LotsScope(BranchScope):
    after = serializers.IntegerField(min_value=0, default=0)


class PreparedDemandScope(LotsScope):
    days = serializers.IntegerField(min_value=1, max_value=30, default=7)


class ExcessStockScope(LotsScope):
    receipt = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)
    quantity = serializers.DecimalField(max_digits=12, decimal_places=3, min_value=Decimal("0.001"), required=False)

    def validate(self, data):
        if ("receipt" in data) != ("quantity" in data):
            raise ValidationError({"quantity": "stock_excess_select_lot_and_quantity"})
        return data


class ExcessStockLine(StrictSerializer):
    receipt = serializers.IntegerField(min_value=1, max_value=9223372036854775807)
    quantity = serializers.DecimalField(max_digits=12, decimal_places=3, min_value=Decimal("0.001"))


class ExcessStockBatchScope(LotsScope):
    lines = ExcessStockLine(many=True, min_length=2, max_length=50)


class ExpiryScope(LotsScope):
    window = serializers.ChoiceField(choices=EXPIRY_WINDOWS, default=30)
    state = serializers.ChoiceField(choices=EXPIRY_STATES, allow_blank=True, default="")
    price = serializers.ChoiceField(choices=PRICE_STATES, allow_blank=True, default="")
    supplier = serializers.ChoiceField(choices=("missing",), allow_blank=True, default="")
    restricted = serializers.BooleanField(default=False)
    lot_missing = serializers.BooleanField(default=False)
    export_revision = serializers.RegexField(r"^[0-9a-f]{64}$", required=False)


class MaterialInput(BranchScope):
    name = serializers.CharField(max_length=180)
    category = serializers.CharField(max_length=80, allow_blank=True, default="")
    sku = serializers.CharField(max_length=80, allow_blank=True, default="")
    barcode = serializers.CharField(max_length=80, allow_blank=True, default="")
    requires_receipt_lot = serializers.BooleanField(required=False)
    unit = serializers.ChoiceField(choices=StockMaterial.Units.choices)
    initial = serializers.DecimalField(max_digits=12, decimal_places=3, min_value=Decimal(0), required=False)
    first_receipt_quantity = serializers.DecimalField(max_digits=12, decimal_places=3,
                                                      min_value=Decimal("0.001"), required=False)


class MovementLine(StrictSerializer):
    material = serializers.IntegerField(min_value=1)
    quantity = serializers.DecimalField(max_digits=12, decimal_places=3, min_value=Decimal(0))
    revision = serializers.IntegerField(min_value=0)


def validate_printable_supplier_name(value):
    if value is not None and not value.isprintable():
        raise ValidationError("Use a single-line supplier name.")


class ReceiptDetailsInput(StrictSerializer):
    lot_code = serializers.CharField(max_length=80, required=False)
    expires_on = serializers.DateField(required=False)
    unit_cost = serializers.DecimalField(max_digits=14, decimal_places=4, min_value=Decimal(0), required=False)
    supplier_name = serializers.CharField(max_length=80, required=False, allow_null=True,
                                          validators=[validate_printable_supplier_name])


class ReceiptExpiryInput(BranchScope):
    receipt = serializers.IntegerField(min_value=1, max_value=9223372036854775807)
    expires_on = serializers.DateField()
    reason = serializers.CharField(max_length=250)


class ReceiptOpeningInput(BranchScope):
    receipt = serializers.IntegerField(min_value=1, max_value=9223372036854775807)
    opened_on = serializers.DateField()
    usable_through = serializers.DateField()
    source = serializers.CharField(max_length=180)
    whole_receipt_confirmed = serializers.BooleanField()


class ReceiptLotCodeInput(BranchScope):
    receipt = serializers.IntegerField(min_value=1, max_value=9223372036854775807)
    lot_code = serializers.RegexField(r"^[^\r\n]+$", max_length=80)
    reason = serializers.CharField(max_length=250)


class ReceiptSupplierInput(BranchScope):
    receipt = serializers.IntegerField(min_value=1, max_value=9223372036854775807)
    supplier_name = serializers.CharField(max_length=80, validators=[validate_printable_supplier_name])
    reason = serializers.CharField(max_length=250)


class ReceiptMetadataBatchInput(BranchScope):
    receipts = serializers.ListField(child=serializers.IntegerField(min_value=1, max_value=9223372036854775807),
                                     min_length=2, max_length=stock_receipt_metadata_batch.MAX_RECEIPTS)
    reason = serializers.CharField(max_length=250)

    def validate_receipts(self, value):
        if len(set(value)) != len(value):
            raise ValidationError("Select each receipt once.")
        return sorted(value)


class ReceiptSupplierBatchInput(ReceiptMetadataBatchInput):
    supplier_name = serializers.CharField(max_length=80, validators=[validate_printable_supplier_name])


class ReceiptSupplierBatchConfirmInput(ReceiptSupplierBatchInput):
    confirmation = serializers.CharField(max_length=256)


class ReceiptExpiryBatchInput(ReceiptMetadataBatchInput):
    expires_on = serializers.DateField()


class ReceiptExpiryBatchConfirmInput(ReceiptExpiryBatchInput):
    confirmation = serializers.CharField(max_length=256)


class ReceiptLotCodeLine(StrictSerializer):
    receipt = serializers.IntegerField(min_value=1, max_value=9223372036854775807)
    lot_code = serializers.RegexField(r"^[^\r\n]+$", max_length=80)


class ReceiptLotCodeBatchInput(BranchScope):
    lot_codes = ReceiptLotCodeLine(many=True, min_length=2, max_length=stock_receipt_metadata_batch.MAX_RECEIPTS)
    reason = serializers.CharField(max_length=250)

    def validate_lot_codes(self, value):
        if len({row["receipt"] for row in value}) != len(value):
            raise ValidationError("Select each receipt once.")
        return sorted(value, key=lambda row: row["receipt"])


class ReceiptLotCodeBatchConfirmInput(ReceiptLotCodeBatchInput):
    confirmation = serializers.CharField(max_length=256)


class PurchasePackagingInput(BranchScope):
    expected_revision = serializers.IntegerField(min_value=0, max_value=2147483647)
    units_per_package = serializers.DecimalField(max_digits=12, decimal_places=3,
                                                 min_value=Decimal("0.001"), allow_null=True)


class BranchLimitsInput(BranchScope):
    expected_revision = serializers.IntegerField(min_value=0, max_value=2147483647)
    minimum = serializers.DecimalField(max_digits=12, decimal_places=3, min_value=Decimal(0), allow_null=True)
    maximum = serializers.DecimalField(max_digits=12, decimal_places=3, min_value=Decimal(0), allow_null=True)


class ManufacturerDetailsInput(BranchScope):
    expected_revision = serializers.IntegerField(min_value=0, max_value=2147483647)
    name = serializers.CharField(max_length=120, allow_blank=True)
    article = serializers.CharField(max_length=80, allow_blank=True)

    def validate(self, data):
        for field in ("name", "article"):
            if data[field] and not data[field].isprintable():
                raise ValidationError({field: "Use single-line text."})
        return data


class GTINInput(BranchScope):
    expected_revision = serializers.IntegerField(min_value=0, max_value=2147483647)
    number = serializers.JSONField()

    def validate_number(self, value):
        if not isinstance(value, str):
            raise ValidationError("stock_invalid_gtin")
        value = value.strip()
        if value and not stock.valid_gtin(value):
            raise ValidationError("stock_invalid_gtin")
        return value


class StorageInstructionInput(BranchScope):
    expected_revision = serializers.IntegerField(min_value=0, max_value=2147483647)
    instructions = serializers.CharField(max_length=500, allow_blank=True)
    source = serializers.CharField(max_length=160, allow_blank=True)

    def validate_instructions(self, value):
        value = value.replace("\r\n", "\n")
        if any(line and not line.isprintable() for line in value.split("\n")):
            raise ValidationError("stock_storage_instruction_text")
        return value

    def validate_source(self, value):
        if value and not value.isprintable():
            raise ValidationError("stock_storage_instruction_text")
        return value


class LotRemovalInput(StrictSerializer):
    receipt_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807)
    quantity = serializers.DecimalField(max_digits=12, decimal_places=3, min_value=Decimal("0.001"))


class PurchaseSimulationInput(BranchScope):
    quantity = serializers.DecimalField(max_digits=12, decimal_places=3, min_value=Decimal("0.001"))
    unit_price = serializers.DecimalField(max_digits=14, decimal_places=4, min_value=Decimal(0))
    delivery_cost = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal(0))
    arrival_on = serializers.DateField()
    payment_on = serializers.DateField()
    expires_on = serializers.DateField(required=False)


class InventoryMovementLine(MovementLine):
    units_per_package = serializers.DecimalField(max_digits=12, decimal_places=3,
                                                 min_value=Decimal("0.001"), required=False)
    receipt_details = ReceiptDetailsInput(required=False)
    lot_removals = LotRemovalInput(many=True, required=False, min_length=1, max_length=50)


class MovementInput(BranchScope):
    kind = serializers.ChoiceField(choices=[StockMovement.Kinds.COUNT, StockMovement.Kinds.RECEIPT])
    reason = serializers.CharField(max_length=250, allow_blank=True, default="")
    lines = InventoryMovementLine(many=True, min_length=1, max_length=50)


class VisitHistoryScope(BusinessScope):
    before = serializers.IntegerField(min_value=1, required=False)


class VisitCatalogScope(BusinessScope):
    search = serializers.CharField(max_length=128, allow_blank=True, default="")
    after = serializers.IntegerField(min_value=0, default=0)


class VisitReceiptLotsScope(BusinessScope):
    material = serializers.IntegerField(min_value=1)
    after = serializers.IntegerField(min_value=0, default=0)


class VisitMovementLine(MovementLine):
    confirmed_receipt = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)


class VisitMovementInput(BusinessScope):
    lines = VisitMovementLine(many=True, min_length=1, max_length=50)
    preparation_token = serializers.UUIDField(required=False)


class ReturnOptionsScope(BusinessScope):
    movement = serializers.IntegerField(min_value=1, max_value=9223372036854775807)


class ReturnInput(BusinessScope):
    source = serializers.IntegerField(min_value=1, max_value=9223372036854775807)
    quantity = serializers.DecimalField(max_digits=12, decimal_places=3, min_value=Decimal("0.001"))
    reason = serializers.CharField(max_length=250)
    physically_confirmed = serializers.BooleanField()


def validated(serializer, data):
    form = serializer(data=data)
    form.is_valid(raise_exception=True)
    return dict(form.validated_data)


def receipt_batch_values(data, field):
    if field == stock_receipt_metadata_batch.LOT_CODE:
        lot_codes = {row["receipt"]: row["lot_code"] for row in data["lot_codes"]}
        return list(lot_codes), lot_codes
    return data["receipts"], data[field]


def expiry_csv(request, business, branch, payload):
    out = StringIO()
    writer = csv.writer(out)
    fields = ("receipt_id", "material", "sku", "unit", "lot_code", "expires_on", "state", "quantity")
    if payload["currency"] is not None:
        fields += ("unit_cost",)
    if payload["supplier_available"]:
        fields += ("supplier_name", "supplier_status")
    if payload.get("restricted"):
        fields += ("restriction",)
    fields += ("opened_on",)
    writer.writerow(("branch_id", "as_of", "cutoff", *fields))
    for item in payload["items"]:
        writer.writerow([branch.pk, payload["today"], payload["cutoff"], *(safe_csv_cell(item[field]) for field in fields)])
    response = HttpResponse(out.getvalue(), content_type="text/csv; charset=utf-8")
    response["Content-Disposition"] = 'attachment; filename="stock-expiry.csv"'
    response["Cache-Control"] = "private, no-store"
    write_audit_log(request, AuditLog.Actions.CREATE, branch, business=business, metadata={
        "kind": "export", "entity_type": "analytics_report", "report": "stock_expiry", "count": len(payload["items"]),
    })
    return response


class StockViewSet(viewsets.GenericViewSet):
    permission_classes = [IsAuthenticated]
    lookup_value_regex = r"\d+"

    def scoped(self, data):
        actor = self.request.user
        business = stock.stock_business(actor, data["business"])
        return actor, business, stock.branch_for(actor, business, data["branch"])

    def command(self, business, action_name, data, operation):
        stock.assert_internal_authority(business)
        result = stock.idempotent_stock_command(actor=self.request.user, business=business, action=action_name,
            key=self.request.headers.get("Idempotency-Key"), payload=data, operation=operation)
        return Response(result.data, status=result.status_code)

    @action(detail=False, methods=["get"])
    def context(self, request):
        business_id = validated(BusinessScope, request.query_params)["business"]
        business = stock.stock_business(request.user, business_id)
        return Response(stock.inventory_context(request.user, business))

    @action(detail=False, methods=["get"], url_path="prepared-demand")
    def prepared_demand(self, request):
        data = validated(PreparedDemandScope, request.query_params)
        actor, business, branch = self.scoped(data)
        result = stock_prepared_demand.prepared_demand(actor, business, branch, days=data["days"], after=data["after"])
        return Response(result, headers={"Cache-Control": "private, no-store"})

    @action(detail=False, methods=["get", "post"], url_path="material-kits")
    def material_kits(self, request):
        if request.method == "GET":
            data = validated(StockKitHistoryScope, request.query_params)
            actor, business, branch = self.scoped(data)
            return Response(stock_kits.list_kits(actor, business, branch, data.get("service"), data.get("before")),
                            headers={"Cache-Control": "private, no-store"})
        data = validated(StockKitInput, request.data)
        actor, business, branch = self.scoped(data)
        stock_kits.service_for_kit(actor, business, branch, data["service"], edit=True)
        return self.command(business, "save_service_kit", data,
            lambda: stock_kits.save_kit(actor, business, branch, data["service"],
                expected_revision=data["expected_revision"], name=data["name"], lines=data["lines"]))

    def list(self, request):
        data = validated(CatalogScope, request.query_params)
        actor, business, branch = self.scoped(data)
        stock.assert_catalog(actor, business, Actions.VIEW)
        receipt_matching = data.get("purpose") == "receipt_match"
        barcode_lookup = "barcode" in data
        draft_lookup = "material_ids" in data
        if receipt_matching or barcode_lookup or draft_lookup:
            stock.assert_catalog(actor, business, Actions.UPDATE)
        if not receipt_matching and stock.external_authority_enabled(business):
            return Response({"items": [], "next": None, "state": "erp_authoritative"},
                            headers={"Cache-Control": "private, no-store"})
        include_manufacturer = not receipt_matching and stock.manufacturer_details_available()
        include_gtin = not receipt_matching and stock.gtin_details_available()
        include_storage_instruction = not receipt_matching and stock.storage_instruction_available()
        rows = stock.material_rows(business, branch, search=data["search"], category=data["category"],
                                  after=data["after"], label=data.get("label"), barcode=data.get("barcode"),
                                  include_manufacturer=include_manufacturer, include_gtin=include_gtin)
        if draft_lookup:
            rows = rows.filter(pk__in=data["material_ids"])
        if receipt_matching:
            return Response(stock.page(rows, stock.material_identity), headers={"Cache-Control": "private, no-store"})
        if stock.lot_tracking_enabled(business):
            rows = stock.with_usable_quantity(rows, business, branch)
        rows = stock.with_numbered_quantity(rows, business, branch)
        include_packaging = stock.purchase_packaging_available()
        if include_packaging:
            rows = rows.select_related("purchase_packaging")
        if include_manufacturer:
            rows = rows.select_related("manufacturer_details")
        if include_gtin:
            rows = rows.select_related("gtin_details")
        if include_storage_instruction:
            rows = rows.select_related("storage_instruction")
        rows = stock.with_branch_limits(rows, branch)
        return Response(stock.page(rows, lambda row: stock.catalog_material_item(row,
                            include_purchase_packaging=include_packaging, include_manufacturer=include_manufacturer,
                            include_gtin=include_gtin, include_storage_instruction=include_storage_instruction)),
                        headers={"Cache-Control": "private, no-store"} if barcode_lookup or draft_lookup or "label" in data else None)

    @action(detail=True, methods=["get", "post"], url_path="label")
    def material_label(self, request, pk=None):
        query = request.query_params if request.method == "GET" else request.data
        actor, business, branch = self.scoped(validated(BranchScope, query))
        stock.assert_catalog(actor, business, Actions.VIEW)
        if request.method == "POST":
            payload = stock.issue_material_label(actor=actor, business=business, branch=branch, material_id=pk)
        else:
            payload = stock.material_label(business, pk)
        return Response(payload, headers={"Cache-Control": "private, no-store"})

    @action(detail=False, methods=["get"])
    def expiry(self, request):
        data = validated(ExpiryScope, request.query_params)
        actor, business, branch = self.scoped(data)
        payload = expiry_report(actor, business, branch, window=data["window"], state=data["state"],
                                after=data["after"], price=data["price"], supplier=data["supplier"],
                                restricted=data["restricted"], lot_missing=data["lot_missing"],
                                export_revision=data.get("export_revision"))
        if "export_revision" in data:
            return expiry_csv(request, business, branch, payload)
        return Response(payload, headers={"Cache-Control": "private, no-store"})

    def create(self, request):
        data = validated(MaterialInput, request.data)
        actor, business, branch = self.scoped(data)
        stock.assert_catalog(actor, business, Actions.UPDATE)
        fields = {field: data[field] for field in ("name", "category", "sku", "barcode", "unit")}
        return self.command(business, "create", data,
            lambda: stock.add_material(actor=actor, business=business, branch=branch, fields=fields,
                initial=data.get("initial"), first_receipt_quantity=data.get("first_receipt_quantity"),
                requires_receipt_lot=data.get("requires_receipt_lot", False)))

    @action(detail=True, methods=["get"], url_path="history", url_name="history")
    def history(self, request, pk=None):
        data = validated(HistoryScope, request.query_params)
        actor, business, branch = self.scoped(data)
        stock.assert_catalog(actor, business, Actions.VIEW)
        usage_period = (data["usage_from"], data["usage_through"]) if "usage_from" in data else None
        history = stock.material_history(actor, business, branch, pk, data.get("before"),
                                         receipt_id=data.get("receipt"), movement_id=data.get("movement"),
                                         purchase_prices=data["purchase_prices"], usage_period=usage_period)
        return Response(history, headers={"Cache-Control": "private, no-store"})

    @action(detail=True, methods=["post"], url_path="manufacturer")
    def manufacturer(self, request, pk=None):
        material_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807).run_validation(pk)
        data = validated(ManufacturerDetailsInput, request.data)
        actor, business, branch = self.scoped(data)
        stock.assert_manufacturer_details_access(actor, business, branch)
        return self.command(business, "save_manufacturer_details", data | {"material": material_id},
            lambda: stock.save_manufacturer_details(actor=actor, business=business, branch=branch, material_id=material_id,
                expected_revision=data["expected_revision"], name=data["name"], article=data["article"]))

    @action(detail=True, methods=["post"], url_path="gtin")
    def gtin(self, request, pk=None):
        material_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807).run_validation(pk)
        data = validated(GTINInput, request.data)
        actor, business, branch = self.scoped(data)
        stock.assert_gtin_access(actor, business, branch)
        return self.command(business, "save_gtin", data | {"material": material_id},
            lambda: stock.save_gtin(actor=actor, business=business, branch=branch, material_id=material_id,
                expected_revision=data["expected_revision"], number=data["number"]))

    @action(detail=True, methods=["post"], url_path="storage-instruction")
    def storage_instruction(self, request, pk=None):
        material_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807).run_validation(pk)
        data = validated(StorageInstructionInput, request.data)
        actor, business, branch = self.scoped(data)
        stock.assert_storage_instruction_access(actor, business, branch)
        return self.command(business, "save_storage_instruction", data | {"material": material_id},
            lambda: stock.save_storage_instruction(actor=actor, business=business, branch=branch, material_id=material_id,
                expected_revision=data["expected_revision"], instructions=data["instructions"], source=data["source"]))

    @action(detail=True, methods=["get", "post"], url_path="excess-stock")
    def excess_stock(self, request, pk=None):
        material_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807).run_validation(pk)
        data = (validated(ExcessStockBatchScope, request.data) if request.method == "POST"
                else validated(ExcessStockScope, request.query_params))
        actor, business, branch = self.scoped(data)
        result = stock_excess.excess_stock(actor, business, branch, material_id, after=data["after"],
                                          receipt=data.get("receipt"), quantity=data.get("quantity"), selections=data.get("lines"))
        return Response(result, headers={"Cache-Control": "private, no-store"})

    @action(detail=True, methods=["post"], url_path="purchase-simulation")
    def purchase_simulation(self, request, pk=None):
        material_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807).run_validation(pk)
        data = validated(PurchaseSimulationInput, request.data)
        actor, business, branch = self.scoped(data)
        assumptions = {key: value for key, value in data.items() if key not in {"business", "branch"}}
        payload = stock.simulate_purchase(actor=actor, business=business, branch=branch, material_id=material_id, **assumptions)
        return Response(payload, headers={"Cache-Control": "private, no-store"})

    @action(detail=True, methods=["post"], url_path="purchase-packaging")
    def purchase_packaging(self, request, pk=None):
        material_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807).run_validation(pk)
        data = validated(PurchasePackagingInput, request.data)
        actor, business, branch = self.scoped(data)
        stock.assert_purchase_packaging_access(actor, business, branch)
        return self.command(business, "save_purchase_packaging", data | {"material": material_id},
            lambda: stock.save_purchase_packaging(actor=actor, business=business, branch=branch, material_id=material_id,
                expected_revision=data["expected_revision"], units_per_package=data["units_per_package"]))

    @action(detail=True, methods=["post"], url_path="branch-limits")
    def branch_limits(self, request, pk=None):
        material_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807).run_validation(pk)
        data = validated(BranchLimitsInput, request.data)
        actor, business, branch = self.scoped(data)
        stock.assert_branch_limits_access(actor, business, branch)
        return self.command(business, "save_branch_limits", data | {"material": material_id},
            lambda: stock.save_branch_limits(actor=actor, business=business, branch=branch, material_id=material_id,
                expected_revision=data["expected_revision"], minimum=data["minimum"], maximum=data["maximum"]))

    @action(detail=True, methods=["post"], url_path="receipt-expiry")
    def receipt_expiry(self, request, pk=None):
        material_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807).run_validation(pk)
        data = validated(ReceiptExpiryInput, request.data)
        actor, business, branch = self.scoped(data)
        stock_receipt_expiry.assert_receipt_metadata_access(actor, business, branch)
        return self.command(business, "clarify_receipt_expiry", data | {"material": material_id},
            lambda: stock_receipt_expiry.clarify_receipt_expiry(actor=actor, business=business, branch=branch,
                material_id=material_id, receipt_id=data["receipt"], expires_on=data["expires_on"], reason=data["reason"]))

    @action(detail=True, methods=["post"], url_path="receipt-lot-code")
    def receipt_lot_code(self, request, pk=None):
        material_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807).run_validation(pk)
        data = validated(ReceiptLotCodeInput, request.data)
        actor, business, branch = self.scoped(data)
        stock_receipt_expiry.assert_receipt_metadata_access(actor, business, branch, field="lot_code")
        return self.command(business, "clarify_receipt_lot_code", data | {"material": material_id},
            lambda: stock_receipt_expiry.clarify_receipt_lot_code(actor=actor, business=business, branch=branch,
                material_id=material_id, receipt_id=data["receipt"], lot_code=data["lot_code"], reason=data["reason"]))

    @action(detail=True, methods=["post"], url_path="receipt-supplier")
    def receipt_supplier(self, request, pk=None):
        material_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807).run_validation(pk)
        data = validated(ReceiptSupplierInput, request.data)
        actor, business, branch = self.scoped(data)
        stock_receipt_expiry.assert_receipt_supplier_access(actor, business, branch)
        return self.command(business, "clarify_receipt_supplier", data | {"material": material_id},
            lambda: stock_receipt_expiry.clarify_receipt_supplier(actor=actor, business=business, branch=branch,
                material_id=material_id, receipt_id=data["receipt"], supplier_name=data["supplier_name"],
                reason=data["reason"]))

    @action(detail=False, methods=["post"], url_path="receipt-suppliers-preview")
    def receipt_suppliers_preview(self, request):
        return self.preview_receipt_metadata(request, ReceiptSupplierBatchInput, stock_receipt_metadata_batch.SUPPLIER)

    @action(detail=False, methods=["post"], url_path="receipt-suppliers-confirm")
    def receipt_suppliers_confirm(self, request):
        return self.confirm_receipt_metadata(request, ReceiptSupplierBatchConfirmInput, stock_receipt_metadata_batch.SUPPLIER)

    @action(detail=False, methods=["post"], url_path="receipt-expiries-preview")
    def receipt_expiries_preview(self, request):
        return self.preview_receipt_metadata(request, ReceiptExpiryBatchInput, stock_receipt_metadata_batch.EXPIRY)

    @action(detail=False, methods=["post"], url_path="receipt-expiries-confirm")
    def receipt_expiries_confirm(self, request):
        return self.confirm_receipt_metadata(request, ReceiptExpiryBatchConfirmInput, stock_receipt_metadata_batch.EXPIRY)

    @action(detail=False, methods=["post"], url_path="receipt-lot-codes-preview")
    def receipt_lot_codes_preview(self, request):
        return self.preview_receipt_metadata(request, ReceiptLotCodeBatchInput, stock_receipt_metadata_batch.LOT_CODE)

    @action(detail=False, methods=["post"], url_path="receipt-lot-codes-confirm")
    def receipt_lot_codes_confirm(self, request):
        return self.confirm_receipt_metadata(request, ReceiptLotCodeBatchConfirmInput, stock_receipt_metadata_batch.LOT_CODE)

    def preview_receipt_metadata(self, request, serializer, field):
        data = validated(serializer, request.data)
        actor, business, branch = self.scoped(data)
        receipts, value = receipt_batch_values(data, field)
        payload = stock_receipt_metadata_batch.preview(actor, business, branch, receipts=receipts,
                                                       field=field, value=value, reason=data["reason"])
        return Response(payload, headers={"Cache-Control": "private, no-store"})

    def confirm_receipt_metadata(self, request, serializer, field):
        data = validated(serializer, request.data)
        actor, business, branch = self.scoped(data)
        stock_receipt_metadata_batch.assert_update_access(actor, business, branch, field)
        receipts, value = receipt_batch_values(data, field)
        actions_by_field = {
            stock_receipt_metadata_batch.SUPPLIER: "clarify_receipt_suppliers",
            stock_receipt_metadata_batch.EXPIRY: "clarify_receipt_expiries",
            stock_receipt_metadata_batch.LOT_CODE: "clarify_receipt_lot_codes",
        }
        return self.command(business, actions_by_field[field], data, lambda: stock_receipt_metadata_batch.confirm(
            actor, business, branch, receipts=receipts, field=field, value=value, reason=data["reason"],
            confirmation=data["confirmation"],
        ))

    @action(detail=True, methods=["post"], url_path="receipt-opening")
    def receipt_opening(self, request, pk=None):
        material_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807).run_validation(pk)
        data = validated(ReceiptOpeningInput, request.data)
        actor, business, branch = self.scoped(data)
        stock_receipt_expiry.assert_receipt_metadata_access(actor, business, branch)
        return self.command(business, "record_receipt_opening", data | {"material": material_id},
            lambda: stock_receipt_expiry.record_receipt_opening(actor=actor, business=business, branch=branch,
                material_id=material_id, receipt_id=data["receipt"], opened_on=data["opened_on"],
                usable_through=data["usable_through"], source=data["source"], whole_receipt_confirmed=data["whole_receipt_confirmed"]))

    @action(detail=True, methods=["get"])
    def lots(self, request, pk=None):
        data = validated(LotsScope, request.query_params)
        actor, business, branch = self.scoped(data)
        stock.assert_catalog(actor, business, Actions.UPDATE)
        stock.assert_internal_authority(business)
        return Response(stock.count_lots(business, branch, pk, data["after"]),
                        headers={"Cache-Control": "private, no-store"})

    @action(detail=False, methods=["post"])
    def movements(self, request):
        data = validated(MovementInput, request.data)
        actor, business, branch = self.scoped(data)
        stock.assert_catalog(actor, business, Actions.UPDATE)
        stock.assert_receipt_details(actor, business, data["kind"], data["lines"])
        return self.command(business, data["kind"], data, lambda: stock.post_movements(actor=actor,
            business=business, branch=branch, kind=data["kind"], lines=data["lines"], reason=data["reason"]))

    @action(detail=False, methods=["get", "post"], url_path=r"visit/(?P<appointment_id>\d+)")
    def visit(self, request, appointment_id=None):
        data = validated(VisitHistoryScope if request.method == "GET" else VisitMovementInput,
                         request.query_params if request.method == "GET" else request.data)
        actor = request.user
        business = stock.stock_business(actor, data["business"])
        appointment = stock.appointment_for(actor, business, appointment_id)
        allowed = stock.can_consume(actor, business, appointment)
        if request.method == "GET":
            history = stock.visit_history(actor, business, appointment, data.get("before"))
            if stock.external_authority_enabled(business):
                return Response(history | {"can_consume": False, "can_return": False},
                                headers={"Cache-Control": "private, no-store"})
            has_source_lot = any(item["kind"] == StockMovement.Kinds.CONSUMPTION and
                                 any(part["receipt_id"] for part in item.get("lot_allocations", []))
                                 for item in history["items"])
            can_return = (has_source_lot and stock_returns.may_return(actor, business, appointment)
                          and stock_returns.schema_available())
            return Response(history | {"can_consume": allowed, "can_return": can_return},
                            headers={"Cache-Control": "private, no-store"})
        if not allowed:
            raise PermissionDenied()
        return self.command(business, "consume", data | {"appointment": appointment.pk, "branch": appointment.branch_id},
            lambda: stock.post_movements(actor=actor, business=business, branch=appointment.branch,
                kind=StockMovement.Kinds.CONSUMPTION, lines=data["lines"], appointment_id=appointment.pk,
                preparation_token=data.get("preparation_token")))

    @action(detail=False, methods=["get", "post"], url_path=r"visit/(?P<appointment_id>\d+)/return")
    def visit_return(self, request, appointment_id=None):
        reading = request.method == "GET"
        data = validated(ReturnOptionsScope if reading else ReturnInput,
                         request.query_params if reading else request.data)
        actor = request.user
        business = stock.stock_business(actor, data["business"])
        appointment = stock.appointment_for(actor, business, appointment_id)
        stock_returns.assert_return_access(actor, business, appointment)
        if reading:
            return Response(stock_returns.options(business, appointment, data["movement"]),
                            headers={"Cache-Control": "private, no-store"})
        return self.command(business, "return", data | {"appointment": appointment.pk, "branch": appointment.branch_id},
            lambda: stock_returns.post_return(actor=actor, business=business, appointment_id=appointment.pk,
                source_id=data["source"], quantity=data["quantity"], reason=data["reason"],
                physically_confirmed=data["physically_confirmed"]))

    @action(detail=False, methods=["get"], url_path=r"visit/(?P<appointment_id>\d+)/catalog")
    def visit_catalog(self, request, appointment_id=None):
        data = validated(VisitCatalogScope, request.query_params)
        actor = request.user
        business = stock.stock_business(actor, data["business"])
        appointment = stock.appointment_for(actor, business, appointment_id)
        if not stock.can_consume(actor, business, appointment):
            raise PermissionDenied()
        rows = stock.available_material_rows(business, appointment.branch, search=data["search"], after=data["after"])
        return Response(stock.page(rows, stock.visit_material_item))

    @action(detail=False, methods=["get"], url_path=r"visit/(?P<appointment_id>\d+)/receipt-lots")
    def visit_receipt_lots(self, request, appointment_id=None):
        data = validated(VisitReceiptLotsScope, request.query_params)
        actor = request.user
        business = stock.stock_business(actor, data["business"])
        appointment = stock.appointment_for(actor, business, appointment_id)
        if not stock.can_consume(actor, business, appointment):
            raise PermissionDenied()
        stock.assert_internal_authority(business)
        return Response(stock.visit_receipt_lots(business, appointment, data["material"], data["after"]),
                        headers={"Cache-Control": "private, no-store"})
