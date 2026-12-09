import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { Link, useSearchParams } from "react-router";
import { businessConnectorsApi } from "../../api/connectors";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { ErrorState, ForbiddenState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { Tabs } from "../../components/ui/Tabs";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { useDebouncedValue } from "../../hooks/useDebouncedValue";
import { formatDateTime } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { hasPermission, stockSources } from "../../lib/permissions";
import type { Id } from "../../types";
import { useAuth } from "../auth/AuthProvider";
import { merchantSafeIntegrationError } from "../integrations/utils";
import { InternalStockPage } from "./InternalStockPage";

type Source = "internal" | "moysklad";

const columns = ["quantity", "reserve", "available"] as const;

export function StockPage() {
  const { business, isLoading } = useActiveBusiness();
  const { user } = useAuth();
  const { t } = useI18n();
  const [source, setSource] = useState<Source>("internal");
  const [params, setParams] = useSearchParams();
  if (isLoading) return <LoadingState initial />;
  if (!business) return <ForbiddenState />;
  const { internal, external } = stockSources(user, business.id);
  if (!internal && !external) return <ForbiddenState />;
  const expiry = params.get("view") === "expiry";
  if (expiry && !internal) return <ForbiddenState />;
  const shown = expiry ? "internal" : internal && external ? source : internal ? "internal" : "moysklad";
  return <div className="space-y-5">
    {internal && external && <Tabs<Source> value={shown} onChange={value => {
      setSource(value);
      if (expiry && value === "moysklad") setParams({}, { replace: true });
    }} appearance="underline" idPrefix="stock-source" ariaLabel={t("stock.source")}
      options={[{ value: "internal", label: t("stock.internal") }, { value: "moysklad", label: "МойСклад" }]} />}
    <div role={internal && external ? "tabpanel" : undefined} aria-labelledby={internal && external ? `stock-source-tab-${shown}` : undefined} id={`stock-source-panel-${shown}`}>
      {shown === "internal" ? <InternalStockPage key={business.id} business={business.id} timezone={business.timezone} />
        : <StockInventory key={business.id} businessId={business.id} timezone={business.timezone} canManage={hasPermission(user, business.id, "integrations", "manage")} />}
    </div>
  </div>;
}

function StockInventory({ businessId, timezone, canManage }: { businessId: Id; timezone?: string; canManage: boolean }) {
  const { t, language } = useI18n();
  const client = useQueryClient();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const debouncedSearch = useDebouncedValue(search.trim(), 300);
  const query = useQuery({
    queryKey: ["moysklad-inventory", businessId, debouncedSearch, page],
    queryFn: ({ signal }) => businessConnectorsApi.moyskladInventory(businessId, debouncedSearch, page, signal),
    refetchInterval: ({ state }) => {
      const current = state.data?.connection?.latest?.status;
      return current === "queued" || current === "running" ? 2000 : 30000;
    },
  });
  const data = query.data;
  const connection = data?.connection;
  const sync = useMutation({
    mutationFn: (connectorId: Id) => businessConnectorsApi.moyskladSync(connectorId),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["moysklad-inventory", businessId] });
      void client.invalidateQueries({ queryKey: ["moysklad-status", connection?.id] });
      void client.invalidateQueries({ queryKey: ["connector-sync-runs"] });
    },
  });
  const status = connection?.latest?.status;
  const syncing = status === "running" || status === "queued";
  const locale = language === "kk" ? "kk-KZ" : language === "ru" ? "ru-KZ" : "en-GB";
  const numbers = new Intl.NumberFormat(locale, { maximumFractionDigits: 6 });
  const displayQuantity = (value: string | null) =>
    value === null || value === "" || !Number.isFinite(Number(value)) ? t("management.stock.unknown") : numbers.format(Number(value));
  const needsSetup = !connection || !connection.available || !connection.token_saved || !connection.stock_selected;
  const stateText = needsSetup ? "setupRequired" : !connection.enabled ? "unavailable" : "empty";
  const date = connection?.stock_synced_at;

  return <section className="min-w-0 space-y-5" aria-labelledby="stock-title">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 id="stock-title" className="text-xl font-semibold">{t("management.stock.title")}</h2>
        <p className="mt-1 text-sm text-platforma-subtle">
          {date ? t("management.stock.syncedAt", { date: formatDateTime(date, timezone, true, locale) }) : t("management.stock.description")}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {canManage && needsSetup && data && <Link className="platforma-focus-ring inline-flex min-h-11 items-center rounded-control px-2 text-sm font-medium text-brand-700 underline" to="/app/settings#integrations">{t("management.stock.settings")}</Link>}
        {canManage && connection?.enabled && !needsSetup && <Button variant="secondary" isLoading={sync.isPending} disabled={syncing} onClick={() => sync.mutate(connection.id)}>
          <RefreshCw size={16} aria-hidden="true" /> {t("management.stock.sync")}
        </Button>}
      </div>
    </header>

    {query.error && <ErrorState error={query.error} onReadRetry={() => { void query.refetch(); }} retrying={query.isFetching} />}
    {sync.error && <ErrorState error={sync.error} />}
    {syncing && <StatusNotice compact tone="info" title={t("management.stock.syncing")} />}
    {status === "failed" && connection?.latest && <StatusNotice compact tone="warning" title={t("management.stock.failed")}
      description={merchantSafeIntegrationError(connection.latest.error, t, canManage)} />}
    {data && !syncing && (needsSetup || (connection && !connection.enabled)) && (data.count > 0 || query.isFetching) &&
      <StatusNotice compact tone="warning" title={t(`management.stock.${stateText}`)} />}

    <div className="management-toolbar-search">
      <Input label={t("management.stock.search")} value={search} maxLength={128}
        onChange={event => { setSearch(event.target.value); setPage(1); }} />
    </div>
    {query.isPending ? <LoadingState /> : data && !query.error && (
      data.results.length ? <>
        <table className="management-table">
          <caption className="sr-only">{t("management.stock.title")}</caption>
          <thead><tr className="border-y border-platforma-border text-platforma-subtle">
            {["product", ...columns].map(column => <th key={column} scope="col">{t(`management.stock.${column}`)}</th>)}
          </tr></thead>
          <tbody>{data.results.map(item => <tr key={item.external_id} className="border-b border-platforma-border">
            <td className="break-words"><span className="management-cell-text font-semibold" title={item.name || item.sku || undefined}>{item.name || item.sku || t("management.stock.unknown")}</span>
              {item.sku && item.name && <span className="management-cell-text mt-1 text-xs text-platforma-subtle" title={item.sku}>{item.sku}</span>}</td>
            {columns.map(column => <td key={column} data-label={t(`management.stock.${column}`)}
              className="management-number stock-quantity">{displayQuantity(item[column])}</td>)}
          </tr>)}</tbody>
        </table>
        {(data.previous || data.next) && <nav className="flex items-center justify-end gap-3" aria-label={t("management.stock.pagination")}>
          <Button variant="secondary" disabled={!data.previous} onClick={() => setPage(page - 1)}>{t("management.stock.previous")}</Button>
          <span className="text-sm tabular-nums">{page}</span>
          <Button variant="secondary" disabled={!data.next} onClick={() => setPage(page + 1)}>{t("management.stock.next")}</Button>
        </nav>}
      </> : !syncing && <p className="border-t border-platforma-border py-10 text-center text-sm text-platforma-subtle">
        {t(debouncedSearch && (!needsSetup || date || connection?.products_synced_at) ? "management.stock.noMatch"
          : stateText === "empty" && (date || connection?.products_synced_at) ? "management.stock.noItems" : `management.stock.${stateText}`)}
      </p>
    )}
  </section>;
}
