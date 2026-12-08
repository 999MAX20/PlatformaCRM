import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { clientsApi } from "../../api/clients";
import { normalizeAppError } from "../../api/appError";
import { medicalPatientsApi } from "../../api/medicalPatients";
import { useClientSearch } from "../../hooks/useClientSearch";
import { useDebouncedValue } from "../../hooks/useDebouncedValue";
import { useI18n } from "../../lib/i18n";
import { SearchableSelect } from "../ui/SearchableSelect";
import { ErrorState } from "../ui/StateViews";
import type { Client } from "../../types";

const option = (client: Client, showClientNumber = false) => ({
  value: String(client.id),
  label: showClientNumber ? `№ ${client.id} · ${client.full_name}` : client.full_name,
  description: [client.phone, client.email].filter(Boolean).join(" · "),
});

export function ClientPicker({ value, onChange, businessId, error, label, placeholder, createAction, bookingIdentifiers, showClientNumber, disabled, excludeId }: {
  value: string; onChange: (value: string) => void; businessId?: number;
  error?: string; label?: string; placeholder?: string; createAction?: ReactNode;
  bookingIdentifiers?: { medicalBranch?: number };
  showClientNumber?: boolean;
  disabled?: boolean; excludeId?: number;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const kind = bookingIdentifiers && /^\d{12}$/.test(query.trim()) ? "iin"
    : bookingIdentifiers && /^[1-9]\d{0,14}$/.test(query.trim()) ? "card" : null;
  const search = useClientSearch(kind === "iin" ? "" : query, open && kind !== "iin", businessId);
  const identifier = useDebouncedValue(query.trim(), 300);
  const identifierAllowed = Boolean(search.allowed && kind && (kind === "card" || bookingIdentifiers?.medicalBranch));
  const lookup = useQuery({
    queryKey: ["booking-client-identifier", search.businessId, search.userId, bookingIdentifiers?.medicalBranch,
      kind, identifierAllowed ? identifier : ""],
    enabled: open && identifierAllowed && identifier === query.trim(),
    gcTime: 0, retry: false,
    queryFn: async ({ signal }) => {
      try {
        if (kind === "iin") {
          const page = await medicalPatientsApi.resolve({ business_id: search.businessId!, branch_id: bookingIdentifiers!.medicalBranch!,
            kind: "iin", query: identifier, include_archived: false, offset: 0, limit: 15 }, signal);
          return page.results.map(row => ({ value: String(row.client_id), label: row.full_name, description: `№ ${row.client_id}` }));
        }
        const client = await clientsApi.get(Number(identifier));
        return client.business === search.businessId && !client.is_archived ? [option(client)] : [];
      } catch (cause) {
        if (["permission", "not_found"].includes(normalizeAppError(cause).category)) return [];
        throw cause;
      }
    },
  });
  const selected = useQuery({
    queryKey: ["clients", "picker-value", search.businessId, search.userId, value],
    queryFn: () => clientsApi.get(Number(value)),
    enabled: Boolean(value && search.allowed), retry: false,
  });
  const selectedClient = search.allowed && !selected.isError && selected.data?.business === search.businessId ? selected.data : undefined;
  const found = identifierAllowed && identifier === query.trim() ? lookup.data || [] : [];
  const normalOptions = (kind === "iin" ? [] : search.clients).map(client => {
    const row = option(client, showClientNumber);
    return bookingIdentifiers && !showClientNumber
      ? { ...row, description: [`№ ${client.id}`, row.description].filter(Boolean).join(" · ") }
      : row;
  });
  const options = [...found, ...normalOptions.filter(row => !found.some(match => match.value === row.value))]
    .filter(row => Number(row.value) !== excludeId);
  return <div>
    <SearchableSelect emptyAction={createAction} error={error} label={label || t("common.client")} value={value} onChange={onChange}
      placeholder={placeholder || t("appointment.selectClient")} disabled={disabled || !search.allowed}
      options={options} selectedOption={selectedClient ? option(selectedClient, showClientNumber) : undefined}
      remote={{ onSearch: setQuery, onOpen: next => { setOpen(next); if (!next) setQuery(""); },
        loading: search.loading || (identifierAllowed && (lookup.isFetching || identifier !== query.trim())),
        error: (identifierAllowed ? lookup.error : null) || (kind !== "iin" ? search.error : null),
        retry: () => identifierAllowed && lookup.error ? lookup.refetch({ cancelRefetch: false }) : search.refetch({ cancelRefetch: false }),
        hasMore: kind !== "iin" && Boolean(search.hasNextPage),
        loadMore: () => { void search.fetchNextPage(); }, loadingMore: search.isFetchingNextPage }} />
    {value && selected.isPending && search.allowed ? <p role="status">{t("common.loading")}</p> : null}
    {selected.isError && search.allowed ? <ErrorState error={selected.error} onReadRetry={() => selected.refetch({ cancelRefetch: false })} retrying={selected.isFetching} /> : null}
  </div>;
}
