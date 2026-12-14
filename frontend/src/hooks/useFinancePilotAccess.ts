import { useQuery } from "@tanstack/react-query";
import { financePreferencesApi } from "../api/financePreferences";
import { financePilotAccess } from "../lib/financePilot";
import type { Business, CurrentUser } from "../types";

export function useFinancePilotAccess(user: CurrentUser | null, business?: Business | null) {
  const access = financePilotAccess(user, business);
  const result = useQuery({
    queryKey: ["finance-pilot-access", business?.id, user?.id],
    queryFn: ({ signal }) => financePreferencesApi.capabilities(business!.id, signal),
    enabled: access.reports,
    retry: false,
  });
  return {
    reports: access.reports && result.isSuccess && result.data.capabilities.some(item => item.key === "periods" && item.can_open),
    // Do not briefly point a reporting user to the cashier while capabilities load.
    cash: access.cash && (!access.reports || !result.isPending),
  };
}
