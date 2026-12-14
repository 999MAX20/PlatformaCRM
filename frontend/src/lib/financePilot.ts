import type { Business, CurrentUser } from "../types";
import { canOpenFinanceSettings, canViewFinanceAmounts, getActiveMembership, getPermissionScope } from "./permissions";

export function isManualDentalFinance(business: Business) {
  return business.business_type === "dentistry" && business.currency === "KZT"
    && business.financial_source_mode === "manual";
}

export function canViewAccountingReport(user: CurrentUser | null, business?: Business | null) {
  if (!business || !isManualDentalFinance(business) || !business.cash_shifts_enabled) return false;
  const member = getActiveMembership(user, business.id);
  return (member?.staff_position === "accountant" || (!member?.staff_position && member?.role === "accountant"))
    && getPermissionScope(user, business.id, "cash_accounting_reports") === "business";
}

export function financePilotAccess(user: CurrentUser | null, business?: Business | null) {
  if (!business || !isManualDentalFinance(business)) return { reports: false, cash: false };
  const { id } = business;
  return {
    reports: canOpenFinanceSettings(user, id) && getPermissionScope(user, id, "appointments") === "business",
    cash: canViewAccountingReport(user, business) || (Boolean(business.cash_shifts_enabled) && canViewFinanceAmounts(user, id)
      && ["payments", "clients"].every(resource => getPermissionScope(user, id, resource) === "business")),
  };
}

export const financeToday = "/app/finance/cashflow?period=today";
