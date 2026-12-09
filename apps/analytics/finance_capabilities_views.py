from django.conf import settings
from rest_framework import serializers
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import PermissionDenied
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.analytics.manual_finance import can_view_manual_accruals, manual_finance_allowed
from apps.branches.access import assert_all_branch_access
from apps.businesses.access import Actions, Resources, can, can_view_sensitive_field, user_is_business_owner
from apps.businesses.capabilities import resource_is_enabled
from apps.businesses.models import Business, RolePermission
from apps.payments.cash_shifts import registers_for
from apps.payments.period_models import FinancialPeriod
from apps.payments.period_views import PeriodScope
from apps.payments.payroll_terms import payroll_terms_business
from apps.payments.selectors import payment_business
from apps.payments.tax_rules import has_tax_rules_role, tax_rules_available
from apps.procurement.stock import catalog_allowed, lot_tracking_enabled
from apps.procurement.stock_models import StockReceiptDetails

from .finance_preferences import payroll_visibility, save_payroll_visibility


class PayrollVisibilityInput(PeriodScope):
    visible = serializers.BooleanField()
    revision = serializers.DateTimeField(allow_null=True)


def network_access(actor, business, resource, action=Actions.VIEW):
    permission = can(actor, business, resource, action)
    return resource_is_enabled(business, resource) and permission.allowed and permission.scope == RolePermission.Scopes.BUSINESS


def finance_capabilities(actor, business):
    def item(key, state, can_open=False):
        return {"key": key, "state": state, "can_open": can_open}

    dentistry = (settings.DENTAL_FINANCIAL_EVENTS_ENABLED and business.currency == "KZT"
                 and business.business_type == Business.BusinessTypes.DENTISTRY)
    journal = can_view_manual_accruals(business, actor)
    manage_finance = can(actor, business, Resources.PAYMENTS, Actions.MANAGE)
    kpi = journal and manage_finance.scope == RolePermission.Scopes.BUSINESS and network_access(actor, business, Resources.TEAM)
    stock = catalog_allowed(actor, business, Actions.VIEW) and lot_tracking_enabled(business)
    integration = network_access(actor, business, Resources.INTEGRATIONS)
    if business.financial_source_mode == "manual":
        source_state = "available"
    else:
        source_state = "needs_review" if business.financial_connector_id else "setup_required"
    has_registers = dentistry and registers_for(actor, business).filter(branch__is_active=True).exists()
    has_periods = journal and FinancialPeriod.objects.filter(business=business).exists()
    has_lots = stock and StockReceiptDetails.objects.filter(movement__material__business=business,
                                                            movement__lot_tracking=True).exists()
    tax_allowed = journal and has_tax_rules_role(actor, business)
    return [
        item("profile", "available", can(actor, business, Resources.SETTINGS, Actions.UPDATE).allowed),
        item("payments", "available", True),
        item("cash_shifts", "available" if has_registers else "setup_required" if dentistry else "unavailable", dentistry),
        item("periods", "available" if has_periods else "setup_required" if journal else "unavailable", journal),
        item("materials", "available" if has_lots else "setup_required" if stock else "unavailable", stock),
        item("kpi", "needs_review" if kpi else "unavailable", kpi),
        item("sources", source_state if integration else "unavailable", integration),
    ] + ([item("tax_rules", "needs_review" if tax_rules_available() else "setup_required", True)] if tax_allowed else [])


def finance_settings_business(actor, business_id):
    business = payment_business(actor, business_id)
    if (not manual_finance_allowed(business, actor) or not network_access(actor, business, Resources.ANALYTICS)
            or not can_view_sensitive_field(actor, business, Resources.PAYMENTS, "amount")):
        raise PermissionDenied("Network finance access is required.")
    assert_all_branch_access(actor, business)
    return business


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def finance_capabilities_view(request):
    form = PeriodScope(data=request.query_params)
    form.is_valid(raise_exception=True)
    actor = request.user
    business = finance_settings_business(actor, form.validated_data["business"])
    visibility = None
    if business.currency == "KZT":
        manage_visibility = network_access(actor, business, Resources.PAYMENTS, Actions.MANAGE)
        visibility = payroll_visibility(business) | {
            "can_change": manage_visibility,
            "can_open": manage_visibility and user_is_business_owner(actor, business),
        }
    return Response({"currency": business.currency, "timezone": business.timezone,
                     "capabilities": finance_capabilities(actor, business), "payroll_visibility": visibility},
                    headers={"Cache-Control": "private, no-store"})


@api_view(["GET", "PATCH"])
@permission_classes([IsAuthenticated])
def payroll_visibility_view(request):
    reading = request.method == "GET"
    form = (PeriodScope if reading else PayrollVisibilityInput)(data=request.query_params if reading else request.data)
    form.is_valid(raise_exception=True)
    actor = request.user
    data = dict(form.validated_data)
    business_id = data.pop("business")
    if reading:
        business = payroll_terms_business(actor, business_id)
        assert_all_branch_access(actor, business)
        preference = payroll_visibility(business)
    else:
        business = finance_settings_business(actor, business_id)
        if business.currency != "KZT" or not network_access(actor, business, Resources.PAYMENTS, Actions.MANAGE):
            raise PermissionDenied("Network finance management access is required.")
        preference = save_payroll_visibility(actor, business, **data)
    return Response(preference, headers={"Cache-Control": "private, no-store"})
