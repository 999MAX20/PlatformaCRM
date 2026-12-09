import { useQuery } from "@tanstack/react-query";
import { Star } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";

import { financePreferencesApi, type FinanceCapability } from "../../api/financePreferences";
import { CrmListWorkspace } from "../../components/crm/CrmListWorkspace";
import { usePageHeader } from "../../components/layout/PageHeaderContext";
import { Button } from "../../components/ui/Button";
import { Surface } from "../../components/ui/Card";
import { Input } from "../../components/ui/Input";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { useAuth } from "../auth/AuthProvider";

const reports = [
  { id: "daily", group: "finance", title: "financeCashflow.todayPayments", href: "/app/finance/cashflow?period=today", period: "today", gate: "periods" },
  { id: "receivables", group: "finance", title: "financeBalances.receivables", href: "/app/finance/receivables", period: "asOf", gate: "periods" },
  { id: "advances", group: "finance", title: "financeBalances.advances", href: "/app/finance/advances", period: "asOf", gate: "periods" },
  { id: "journal", group: "finance", title: "financeJournal.title", href: "/app/finance/operations", period: "range", gate: "periods" },
  { id: "cashflow", group: "cash", title: "financeCashflow.title", href: "/app/finance/cashflow", period: "range", gate: "periods" },
  { id: "shifts", group: "cash", title: "cashShifts.title", href: "/app/finance/shifts", period: "range", gate: "cash_shifts" },
  { id: "profitLoss", group: "economics", title: "profitLoss.title", href: "/app/finance/profit-loss", period: "range", gate: "periods" },
  { id: "materials", group: "economics", title: "financeMaterialCosts.title", href: "/app/finance/costs", period: "range", gate: "materials" },
  { id: "kpi", group: "kpi", title: "teamKpi.title", href: "/app/kpi/team", period: "range", gate: "kpi" },
  { id: "reconciliation", group: "integrations", title: "financeReconciliation.title", href: "/app/finance/reconciliation", period: "range", gate: "periods" },
  { id: "sources", group: "integrations", title: "financeSources.title", href: "/app/finance/settings/integrations", period: "asOf", gate: "sources" },
] as const;

type Report = typeof reports[number];
type ReportId = Report["id"];
type ReportView = "all" | "favorites" | "recent";
const groups = ["finance", "cash", "economics", "kpi", "integrations"] as const;
const reportIds = new Set<string>(reports.map(report => report.id));

function loadReportIds(key: string): ReportId[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(value)
      ? [...new Set(value.filter((item): item is ReportId => typeof item === "string" && reportIds.has(item)))]
      : [];
  } catch {
    return [];
  }
}

function storeReportIds(key: string, value: ReportId[]) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // The catalog remains usable when the browser blocks local preferences.
  }
}

export default function FinanceReportsPage() {
  const { user } = useAuth();
  const { business, error, isLoading } = useActiveBusiness();
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  return <ReportCenter key={`${business.id}:${user.id}`} business={business.id} user={user.id} />;
}

function ReportCenter({ business, user }: { business: Id; user: Id }) {
  const { t, language } = useI18n();
  const { setPageHeader } = usePageHeader();
  const [search, setSearch] = useState("");
  const [group, setGroup] = useState<typeof groups[number] | "">("");
  const [view, setView] = useState<ReportView>("all");
  const preferences = `platforma.finance-reports.${business}.${user}`;
  const [favorites, setFavorites] = useState(() => loadReportIds(`${preferences}.favorites`));
  const [recent, setRecent] = useState(() => loadReportIds(`${preferences}.recent`));
  const capabilities = useQuery({
    queryKey: ["finance-capabilities", business, user],
    queryFn: ({ signal }) => financePreferencesApi.capabilities(business, signal),
    retry: false, gcTime: 0,
  });
  const title = t("financeReportCenter.title");
  useEffect(() => {
    setPageHeader({ title });
    return () => setPageHeader(null);
  }, [setPageHeader, title]);
  const byKey = new Map(capabilities.data?.capabilities.map(item => [item.key, item]));
  const authorized = reports.filter(report => byKey.get(report.gate)?.can_open &&
    (report.id !== "materials" || byKey.get("periods")?.can_open));
  const availableGroups = groups.filter(item => authorized.some(report => report.group === item));
  const term = search.trim().toLocaleLowerCase(language);
  const visible = authorized.filter(report =>
    (!group || report.group === group) &&
    (view === "all" || (view === "favorites" ? favorites : recent).includes(report.id)) &&
    (!term || [t(report.title), t(`financeReportCenter.description.${report.id}`)]
      .some(value => value.toLocaleLowerCase(language).includes(term))));

  function toggleFavorite(id: ReportId) {
    const next = favorites.includes(id) ? favorites.filter(item => item !== id) : [...favorites, id];
    setFavorites(next);
    storeReportIds(`${preferences}.favorites`, next);
  }

  function markOpened(id: ReportId) {
    const next = [id, ...recent.filter(item => item !== id)].slice(0, 8);
    setRecent(next);
    storeReportIds(`${preferences}.recent`, next);
  }

  function card(report: Report, state?: FinanceCapability["state"]) {
    const name = t(report.title);
    return <Surface as="li" key={report.id} padding="md" className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-1 items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <h3 className="break-words font-semibold">{name}</h3>
          <p className="text-sm text-platforma-subtle">{t(`financeReportCenter.description.${report.id}`)}</p>
        </div>
        <Button variant="ghost" className="min-h-11 min-w-11 shrink-0 !px-0"
          aria-label={t("financeReportCenter.favoriteReport", { name })} aria-pressed={favorites.includes(report.id)}
          onClick={() => toggleFavorite(report.id)}>
          <Star size={20} aria-hidden fill={favorites.includes(report.id) ? "currentColor" : "none"} />
        </Button>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-3 text-sm">
        <span className="text-platforma-subtle">{t(`financeReportCenter.period.${report.period}`)}
          {state && state !== "available" && ` · ${t(`financeCapabilities.${state}`)}`}</span>
        <Link to={report.href} aria-label={`${t("financeCapabilities.open")} ${name}`} onClick={() => markOpened(report.id)}
          className="platforma-focus-ring inline-flex min-h-11 items-center font-medium underline underline-offset-4">
          {t("financeCapabilities.open")}
        </Link>
      </div>
    </Surface>;
  }

  return <CrmListWorkspace title={title} testId="finance-reports" busy={capabilities.isFetching}
    backLink={<Link to="/app/finance" className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4">
      {t("financeOverview.title")}</Link>}>
    {capabilities.isPending && <LoadingState />}
    {capabilities.error && <ErrorState error={capabilities.error} onReadRetry={() => capabilities.refetch()} />}
    {capabilities.isSuccess && <>
      <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-[minmax(12rem,2fr)_minmax(0,1fr)_minmax(0,1fr)]">
        <Input type="search" label={t("financeReportCenter.search")} value={search} onChange={event => setSearch(event.target.value)} />
        <Select label={t("financeReportCenter.group")} value={group}
          options={[{ value: "", label: t("common.all") }, ...availableGroups.map(item => ({
            value: item, label: t(`financeReportCenter.group.${item}`),
          }))]} onChange={event => setGroup(event.target.value as typeof group)} />
        <Select label={t("financeReportCenter.show")} value={view}
          options={["all", "favorites", "recent"].map(item => ({ value: item, label: t(`financeReportCenter.view.${item}`) }))}
          onChange={event => setView(event.target.value as ReportView)} />
      </div>
      {!visible.length && <EmptyState title={t("financeReportCenter.empty")} />}
      {view === "recent" && visible.length > 0 && <section className="space-y-2">
        <h2 className="font-semibold">{t("financeReportCenter.view.recent")}</h2>
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {[...visible].sort((a, b) => recent.indexOf(a.id) - recent.indexOf(b.id)).map(report =>
            card(report, report.gate === "periods" ? undefined : byKey.get(report.gate)?.state))}
        </ul>
      </section>}
      {view !== "recent" && availableGroups.map(item => {
        const entries = visible.filter(report => report.group === item);
        return entries.length > 0 && <section key={item} className="space-y-2">
          <h2 className="font-semibold">{t(`financeReportCenter.group.${item}`)}</h2>
          <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {entries.map(report => card(report, report.gate === "periods" ? undefined : byKey.get(report.gate)?.state))}
          </ul>
        </section>;
      })}
    </>}
  </CrmListWorkspace>;
}
