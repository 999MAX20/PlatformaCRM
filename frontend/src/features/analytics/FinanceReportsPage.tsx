import { FinanceScreen, FinanceSearch, Segments } from "./finance/FinancePanels";
import { useQuery } from "@tanstack/react-query";
import { Star, ChartColumn, CalendarDays, Landmark, Wallet, FileChartColumn, ArrowRight } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";

import { financePreferencesApi, type FinanceCapability } from "../../api/financePreferences";
import { Button } from "../../components/ui/Button";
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
  const title = t("fin.reports");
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
    const Icon = { finance: Wallet, cash: Landmark, economics: ChartColumn, kpi: FileChartColumn, integrations: CalendarDays }[report.group];
    return <li key={report.id}>
      <Link to={report.href} aria-label={`${t("financeCapabilities.open")} ${name}`} onClick={() => markOpened(report.id)}>
        <Icon size={19} aria-hidden />
        <div><strong>{name}</strong><p className="fin-caption-line">{t(`financeReportCenter.description.${report.id}`)}</p>
          <span className="fin-caption-line">{t(`financeReportCenter.period.${report.period}`)}
            {state && state !== "available" && ` · ${t(`financeCapabilities.${state}`)}`}</span>
        </div>
        <ArrowRight size={16} aria-hidden />
      </Link>
        <Button variant="ghost" className="min-h-11 min-w-11 shrink-0 !px-0"
          aria-label={t("financeReportCenter.favoriteReport", { name })} aria-pressed={favorites.includes(report.id)}
          onClick={() => toggleFavorite(report.id)}>
          <Star size={20} aria-hidden fill={favorites.includes(report.id) ? "currentColor" : "none"} />
        </Button>
    </li>;
  }

  return <FinanceScreen title={title} testId="finance-reports" busy={capabilities.isFetching} actions={<>
    <FinanceSearch label={t("financeReportCenter.search")} value={search} onChange={setSearch} />
        <Select label={t("financeReportCenter.group")} value={group}
          options={[{ value: "", label: t("common.all") }, ...availableGroups.map(item => ({
            value: item, label: t(`financeReportCenter.group.${item}`),
          }))]} onChange={event => setGroup(event.target.value as typeof group)} />
  </>}>
    {capabilities.isPending && <LoadingState />}
    {capabilities.error && <ErrorState error={capabilities.error} onReadRetry={() => capabilities.refetch()} />}
    {capabilities.isSuccess && <>
      <Segments label={t("financeReportCenter.show")} value={view} onChange={setView}
        options={([ "all", "favorites", "recent" ] as const).map(value => ({ value, label: t(`financeReportCenter.view.${value}`) }))} />
      {!visible.length && <EmptyState title={t("financeReportCenter.empty")} />}
      {!!visible.length && <ul className="fin-group fin-catalog">
        {(view === "recent" ? [...visible].sort((a, b) => recent.indexOf(a.id) - recent.indexOf(b.id)) : visible)
          .map(report => card(report, report.gate === "periods" ? undefined : byKey.get(report.gate)?.state))}
      </ul>}
    </>}
  </FinanceScreen>;
}
