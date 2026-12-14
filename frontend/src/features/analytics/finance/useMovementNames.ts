import { useQuery } from "@tanstack/react-query";

import { clientsApi } from "../../../api/clients";
import { useDebouncedValue } from "../../../hooks/useDebouncedValue";
import type { CashflowMovement } from "../../../types/analyticsWorkspace";
import type { FinanceAccess } from "./FinanceWorkspace";

const limit = 100;

// Fetch one bounded page and keep only names. A hidden/archived client stays a numbered row.
// For long reports, an explicit search uses the directory filter instead of fetching every page.
export function useMovementNames(access: FinanceAccess, rows: CashflowMovement[], search?: string) {
  const { businessId, userId, payments } = access;
  const clients = [...new Set(rows.flatMap(row => row.client ? [row.client] : []))].sort((a, b) => a - b);
  const byName = search !== undefined && clients.length > limit;
  const term = byName ? search.trim() : "";
  const q = useDebouncedValue(term, 300);
  const ids = byName ? undefined : clients;
  const active = payments && !!userId && clients.length > 0 &&
    (search === undefined || /\p{L}/u.test(search) && (!byName || term.length >= 2));
  const result = useQuery({
    queryKey: ["finance-client-names", businessId, userId, ids, q],
    queryFn: async () => {
      const response = await clientsApi.listFiltered({
        business: businessId, page_size: ids?.length ?? limit, client_ids: ids, q: q || undefined,
      });
      return {
        names: new Map(response.clients.filter(client => client.business === businessId)
          .map(client => [client.id, client.full_name.trim()] as const)),
        partial: !!response.next,
      };
    },
    enabled: active && term === q, retry: false, refetchOnWindowFocus: false, gcTime: 0, staleTime: 15000,
  });
  const current = active && term === q && result.isSuccess ? result.data : undefined;
  return {
    names: current?.names,
    loading: active && (term !== q || result.isPending),
    failed: active && term === q && result.isError,
    partial: current?.partial,
  };
}
