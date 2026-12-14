import { VisitIdentity } from "./BookingVisit";
import { Search, ChevronRight } from "lucide-react";
import { Input } from "../ui/Input";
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
  const inline = Boolean(bookingIdentifiers && !value);
  const [index, setIndex] = useState(-1);
  const kind = bookingIdentifiers && /^\d{12}$/.test(query.trim()) ? "iin"
    : bookingIdentifiers && /^[1-9]\d{0,14}$/.test(query.trim()) ? "card" : null;
  const search = useClientSearch(kind === "iin" ? "" : query, (inline || open) && kind !== "iin", businessId);
  const identifier = useDebouncedValue(query.trim(), 300);
  const identifierAllowed = Boolean(search.allowed && kind && (kind === "card" || bookingIdentifiers?.medicalBranch));
  const lookup = useQuery({
    queryKey: ["booking-client-identifier", search.businessId, search.userId, bookingIdentifiers?.medicalBranch,
      kind, identifierAllowed ? identifier : ""],
    enabled: (inline || open) && identifierAllowed && identifier === query.trim(),
    gcTime: 0, retry: false,
    queryFn: async ({ signal }) => {
      try {
        if (kind === "iin") {
          const page = await medicalPatientsApi.resolve({ business_id: search.businessId!, branch_id: bookingIdentifiers!.medicalBranch!,
            kind: "iin", query: identifier, include_archived: false, offset: 0, limit: 15 }, signal);
          return page.results.map(row => ({ value: String(row.client_id), label: row.full_name, description: `№ ${row.client_id}` }));
        }
        const client = await clientsApi.get(Number(identifier));
        return client.business === search.businessId && !client.is_archived ? [option(client, true)] : [];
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
  if (inline) {
    const list = query.trim() ? options : options.slice(0, 4);
    const pending = search.loading || (identifierAllowed && (lookup.isFetching || identifier !== query.trim()));
    const failure = (identifierAllowed && lookup.error) || (kind !== "iin" && search.error);
    return <div className="bk-lookup">
      <Input autoFocus type="text" autoComplete="off" label={t("medical.booking.surface.lookup")} placeholder={t(bookingIdentifiers?.medicalBranch ? "booking.patientSearch" : "booking.basicSearch")}
        value={query} onChange={event => { setQuery(event.target.value); setIndex(-1); }}
        disabled={disabled || !search.allowed} leftIcon={<Search size={16} />} error={error}
        onKeyDown={event => {
          if (event.key === "Escape" && (query || index >= 0)) {
            event.stopPropagation();
            event.preventDefault();
            setQuery("");
            setIndex(-1);
          } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (!pending && !failure && list.length) {
              setIndex(Math.max(0, Math.min(list.length - 1, index + (event.key === "ArrowDown" ? 1 : -1))));
            }
          } else if (event.key === "Enter") {
            event.preventDefault();
            if (!pending && !failure && list[index]) onChange(list[index].value);
          }
        }} />
      <small>{t(query ? "booking.found" : "medical.booking.surface.recent")}</small>
      {failure ? <ErrorState error={failure} onReadRetry={() => lookup.error ? lookup.refetch() : search.refetch()} retrying={pending} />
        : pending ? <p role="status">{t("common.loading")}</p> : !list.length && <p role="status">{t("medical.booking.surface.noMatches")}</p>}
      {!pending && !failure && !!list.length && <div>{list.map((row, i) => (
        <button className="bk-person visit-result" key={row.value} type="button"
          disabled={disabled} data-active={index === i} onClick={() => onChange(row.value)}>
          <VisitIdentity name={row.label.replace(/^№ \d+ · /, "")} cardId={row.value}
            description={row.description?.replace(/^№ \d+( · )?/, "")} />
          <ChevronRight size={16} aria-hidden />
        </button>
      ))}</div>}
      {Boolean(query.trim()) && kind !== "iin" && search.hasNextPage &&
        <button type="button" disabled={search.isFetchingNextPage} onClick={() => void search.fetchNextPage()}>{t("booking.loadMore")}</button>}
    </div>;
  }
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
