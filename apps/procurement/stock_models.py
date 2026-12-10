from uuid import uuid4

from django.conf import settings
from django.db import models


class StockMaterial(models.Model):
    class Units(models.TextChoices):
        PIECE = "piece", "Piece"
        PAIR = "pair", "Pair"
        PACK = "pack", "Pack"
        ML = "ml", "Milliliter"
        GRAM = "gram", "Gram"

    business = models.ForeignKey("businesses.Business", on_delete=models.PROTECT)
    name = models.CharField(max_length=180)
    category = models.CharField(max_length=80, blank=True)
    sku = models.CharField(max_length=80, blank=True)
    sku_key = models.CharField(max_length=240, blank=True, editable=False)
    barcode = models.CharField(max_length=80, blank=True)
    unit = models.CharField(max_length=12, choices=Units.choices)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["business", "sku_key"],
            condition=~models.Q(sku_key=""), name="stock_unique_sku")]
        indexes = [models.Index(fields=["business", "name", "id"], name="stock_material_catalog")]


class StockMaterialManufacturer(models.Model):
    material = models.OneToOneField(StockMaterial, on_delete=models.PROTECT, related_name="manufacturer_details")
    name = models.CharField(max_length=120, blank=True)
    article = models.CharField(max_length=80, blank=True)
    revision = models.PositiveIntegerField(default=1)


class StockMaterialGTIN(models.Model):
    material = models.OneToOneField(StockMaterial, on_delete=models.PROTECT, related_name="gtin_details")
    number = models.CharField(max_length=14, blank=True, db_index=True)
    revision = models.PositiveIntegerField(default=1)


class StockMaterialStorageInstruction(models.Model):
    material = models.OneToOneField(StockMaterial, on_delete=models.PROTECT, related_name="storage_instruction")
    instructions = models.CharField(max_length=500, blank=True)
    source = models.CharField(max_length=160, blank=True)
    revision = models.PositiveIntegerField(default=1)


class StockServiceKitVersion(models.Model):
    branch = models.ForeignKey("branches.Branch", on_delete=models.PROTECT)
    service = models.ForeignKey("services.Service", on_delete=models.PROTECT)
    revision = models.PositiveIntegerField()
    name = models.CharField(max_length=120)
    lines = models.JSONField()
    author = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["branch", "service", "revision"], name="stock_service_kit_revision")]


class StockMaterialLabel(models.Model):
    material = models.OneToOneField(StockMaterial, on_delete=models.PROTECT, related_name="internal_label")
    code = models.UUIDField(default=uuid4, unique=True, editable=False)


class StockMaterialLotRequirement(models.Model):
    material = models.OneToOneField(StockMaterial, on_delete=models.PROTECT, related_name="lot_requirement")


class StockMaterialPurchasePackaging(models.Model):
    material = models.OneToOneField(StockMaterial, on_delete=models.PROTECT, related_name="purchase_packaging")
    units_per_package = models.DecimalField(max_digits=12, decimal_places=3, null=True)
    revision = models.PositiveIntegerField(default=1)

    class Meta:
        constraints = [models.CheckConstraint(
            condition=models.Q(units_per_package__gt=0) | models.Q(units_per_package__isnull=True),
            name="stock_purchase_package_positive",
        )]


class StockMaterialBranchLimits(models.Model):
    material = models.ForeignKey(StockMaterial, on_delete=models.PROTECT, related_name="branch_limits")
    branch = models.ForeignKey("branches.Branch", on_delete=models.PROTECT)
    minimum = models.DecimalField(max_digits=12, decimal_places=3, null=True)
    maximum = models.DecimalField(max_digits=12, decimal_places=3, null=True)
    revision = models.PositiveIntegerField(default=1)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["material", "branch"], name="stock_material_branch_limits_unique"),
            models.CheckConstraint(condition=(
                (models.Q(minimum__isnull=True) | models.Q(minimum__gte=0))
                & (models.Q(maximum__isnull=True) | models.Q(maximum__gte=0))
                & (models.Q(minimum__isnull=True) | models.Q(maximum__isnull=True)
                   | models.Q(minimum__lte=models.F("maximum")))
            ), name="stock_material_branch_limits_valid"),
        ]


class StockExternalAuthority(models.Model):
    business = models.OneToOneField("businesses.Business", on_delete=models.PROTECT, related_name="stock_external_authority")


class StockMovement(models.Model):
    class Kinds(models.TextChoices):
        OPENING = "opening", "Opening balance"
        RECEIPT = "receipt", "Receipt"
        COUNT = "count", "Inventory count"
        CONSUMPTION = "consumption", "Appointment consumption"
        RETURN = "return", "Appointment material return"
        TRANSFER_OUT = "transfer_out", "Stock transfer dispatch"
        TRANSFER_IN = "transfer_in", "Stock transfer receipt"

    material = models.ForeignKey(StockMaterial, on_delete=models.PROTECT)
    branch = models.ForeignKey("branches.Branch", on_delete=models.PROTECT)
    appointment = models.ForeignKey("scheduling.Appointment", null=True, on_delete=models.SET_NULL)
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)
    kind = models.CharField(max_length=16, choices=Kinds.choices)
    previous = models.DecimalField(max_digits=12, decimal_places=3)
    quantity = models.DecimalField(max_digits=12, decimal_places=3)
    reason = models.CharField(max_length=250, blank=True)
    lot_tracking = models.BooleanField(default=False, editable=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        indexes = [models.Index(fields=["branch", "material", "-id"], name="stock_location_history")]
        constraints = [models.CheckConstraint(condition=models.Q(quantity__gte=0, previous__gte=0), name="stock_quantity_nonnegative")]


LOT_STOCK_IN = (StockMovement.Kinds.RECEIPT, StockMovement.Kinds.TRANSFER_IN)


class StockReceiptDetails(models.Model):
    movement = models.OneToOneField(StockMovement, on_delete=models.PROTECT, related_name="receipt_details")
    lot_code = models.CharField(max_length=80, null=True)
    expires_on = models.DateField(null=True)
    unit_cost = models.DecimalField(max_digits=14, decimal_places=4, null=True)
    currency = models.CharField(max_length=8, null=True)

    class Meta:
        constraints = [models.CheckConstraint(name="stock_receipt_currency_matches_cost", condition=(
            models.Q(unit_cost__isnull=True, currency__isnull=True)
            | models.Q(unit_cost__isnull=False, unit_cost__gte=0, currency="KZT", currency__isnull=False)
        ))]


class StockReceiptSupplier(models.Model):
    movement = models.OneToOneField(StockMovement, on_delete=models.PROTECT, related_name="receipt_supplier")
    name = models.CharField(max_length=80)


class StockLotAllocation(models.Model):
    movement = models.ForeignKey(StockMovement, on_delete=models.PROTECT, related_name="lot_allocations")
    receipt = models.ForeignKey(StockReceiptDetails, on_delete=models.PROTECT, null=True, related_name="allocations")
    quantity = models.DecimalField(max_digits=12, decimal_places=3)
    unit_cost = models.DecimalField(max_digits=14, decimal_places=4, null=True)
    currency = models.CharField(max_length=8, null=True)

    class Meta:
        constraints = [
            models.CheckConstraint(name="stock_lot_allocation_positive", condition=models.Q(quantity__gt=0)),
            models.UniqueConstraint(fields=["movement", "receipt"], condition=models.Q(receipt__isnull=False),
                                    name="stock_one_allocation_per_lot"),
            models.UniqueConstraint(fields=["movement"], condition=models.Q(receipt__isnull=True),
                                    name="stock_one_untracked_allocation"),
            models.CheckConstraint(name="stock_lot_allocation_cost_currency", condition=(
                models.Q(unit_cost__isnull=True, currency__isnull=True)
                | models.Q(receipt__isnull=False, unit_cost__isnull=False, unit_cost__gte=0,
                           currency="KZT", currency__isnull=False)
            )),
        ]


class StockReturnSource(models.Model):
    movement = models.OneToOneField(StockMovement, on_delete=models.PROTECT, related_name="return_source")
    source = models.ForeignKey(StockLotAllocation, on_delete=models.PROTECT, related_name="returns")


class StockTransfer(models.Model):
    business = models.ForeignKey("businesses.Business", on_delete=models.PROTECT)
    source_lot = models.ForeignKey(StockReceiptDetails, on_delete=models.PROTECT)
    destination = models.ForeignKey("branches.Branch", on_delete=models.PROTECT)
    dispatched = models.OneToOneField(StockMovement, on_delete=models.PROTECT, related_name="transfer_dispatch")
    received = models.OneToOneField(StockMovement, on_delete=models.PROTECT, null=True, related_name="transfer_receipt")

    class Meta:
        indexes = [models.Index(fields=["business", "destination", "-id"], name="stock_transfer_destination")]


class StockTransferReceiptPart(models.Model):
    transfer = models.ForeignKey(StockTransfer, on_delete=models.PROTECT, related_name="receipt_parts")
    movement = models.OneToOneField(StockMovement, on_delete=models.PROTECT, related_name="transfer_receipt_part")
