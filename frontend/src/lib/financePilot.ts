import type { Business, CurrentUser } from "../types";
import { canOpenFinanceSettings, canViewFinanceAmounts, getPermissionScope } from "./permissions";

export function isManualDentalFinance(business: Business) {
  return business.business_type === "dentistry" && business.currency === "KZT"
    && business.financial_source_mode === "manual";
}

export function financePilotAccess(user: CurrentUser | null, business?: Business | null) {
  if (!business || !isManualDentalFinance(business)) return { reports: false, cash: false };
  const { id } = business;
  return {
    reports: canOpenFinanceSettings(user, id) && getPermissionScope(user, id, "appointments") === "business",
    cash: Boolean(business.cash_shifts_enabled) && canViewFinanceAmounts(user, id)
      && ["payments", "clients"].every(resource => getPermissionScope(user, id, resource) === "business"),
  };
}

export const financeToday = "/app/finance/cashflow?period=today";
