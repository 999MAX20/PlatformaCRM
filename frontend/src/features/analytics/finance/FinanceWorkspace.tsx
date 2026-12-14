import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeftRight, BookOpen, BriefcaseBusiness, Cable, Calculator, CalendarDays, CalendarRange,
  ChartColumn, ChartNoAxesCombined, ChartPie, CheckCheck, ChevronDown, CreditCard, FileCheck2,
  Files, HandCoins, Landmark, LayoutDashboard, ListChecks, LockKeyhole, Menu, Package, Percent, ReceiptText,
  Scale, Settings2, ShoppingBag, UserRound, Users, Vault, type LucideIcon,
} from "lucide-react";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { useActiveBusiness } from "../../../hooks/useBusiness";
import { dateInTimeZone } from "../../../lib/format";
import { financeView, type FinanceView } from "./financeNavigation";

import { financePreferencesApi, type FinanceCapability } from "../../../api/financePreferences";
import { usePageHeader } from "../../../components/layout/PageHeaderContext";
import { Button } from "../../../components/ui/Button";
import { Dialog } from "../../../components/ui/Overlay";
import { financePilotAccess } from "../../../lib/financePilot";
import { useI18n } from "../../../lib/i18n";
import { canOpenFinanceSettings, getPermissionScope, hasPermission } from "../../../lib/permissions";
import type { Business } from "../../../types";
import { useAuth } from "../../auth/AuthProvider";
import { financeRoutes, presetDates, type Scope } from "./financeModel";
import "./workspace.css";

type Destination = { to: string; title: string; icon: LucideIcon; quick?: string; reason?: string; active?: boolean };
type Section = { title: string; items: Destination[] };

export function useFinanceAccess(business: Business) {
  const { user } = useAuth();
  const pilot = financePilotAccess(user, business);
  const settings = canOpenFinanceSettings(user, business.id);
  const capabilities = useQuery({
    queryKey: ["finance-pilot-access", business.id, user?.id],
    queryFn: ({ signal }) => financePreferencesApi.capabilities(business.id, signal),
    enabled: settings, retry: false, refetchOnMount: false, gcTime: 0,
  });
  const allowed = (key: FinanceCapability["key"]) => Boolean(settings && capabilities.isSuccess &&
    capabilities.data.capabilities.some(item => item.key === key && item.can_open));
  const reports = allowed("periods");
  const manage = getPermissionScope(user, business.id, "payments", "manage") === "business";
  const payroll = capabilities.data?.payroll_visibility;
  const director = settings && business.business_type === "dentistry" && String(business.owner) === String(user?.id);
  const directory = director && business.currency === "KZT" && capabilities.isSuccess;
  const restriction = capabilities.isError ? "fin.loadMenuError" : capabilities.isPending ? "fin.checking"
    : business.currency !== "KZT" || !business.cash_shifts_enabled ? "fin.eventsRequired"
    : business.financial_source_mode === "external" ? "fin.manualRequired" : "fin.accessRequired";
  return {
    director, directory, restriction, businessId: business.id, userId: user?.id, timezone: business.timezone, reports, settings, manage, pilot,
    // During the first successful retry React Query switches from error back to pending.
    menuFailed: settings && (capabilities.isError || (capabilities.isPending && capabilities.errorUpdateCount > 0)),
    menuBusy: capabilities.isFetching, reloadMenu: () => capabilities.refetch({ cancelRefetch: false }),
    payments: hasPermission(user, business.id, "payments") && hasPermission(user, business.id, "clients"),
    materials: reports && allowed("materials"), kpi: allowed("kpi"), taxes: allowed("tax_rules"),
    sources: allowed("sources") && getPermissionScope(user, business.id, "integrations") === "business",
    payroll: settings && manage && Boolean(payroll?.can_open && payroll.visible),
    cash: (director && allowed("cash_shifts")) || (pilot.cash && (allowed("cash_shifts") || !settings)),
    analytics: hasPermission(user, business.id, "analytics"),
    personal: business.business_type === "dentistry" && Boolean(user?.id),
  };
}

export type FinanceAccess = ReturnType<typeof useFinanceAccess>;

function financeSections(page: FinanceView, scope: Scope, access: FinanceAccess, todayRange?: Scope) {
  const route = financeRoutes(scope);
  const range = page === "today" ? todayRange && financeRoutes(todayRange) : route;
  const branch = scope.branch && scope.branch !== "unassigned" ? `?branch=${scope.branch}` : "";
  const sections: Section[] = [];
  const { reports, payments, settings, manage } = access;
  function entry(enabled: boolean, item: Destination, reason = access.restriction): Destination | false {
    if (enabled) return item;
    return access.director ? { ...item, quick: undefined, reason } : false;
  }
  function add(title: string, entries: (Destination | false)[]) {
    const items = entries.filter((item): item is Destination => Boolean(item)).map(item => {
      const address = new URL(item.to, window.location.origin);
      const target = financeView(address);
      return { ...item, active: target === (page === "advances" ? "debts" : page) };
    });
    if (items.length) sections.push({ title, items });
  }
  add("fin.daily", [
    entry(reports, { to: range?.overview ?? `/app/finance${branch}`, title: "fin.overview", icon: LayoutDashboard, quick: "fin.overview" }),
    entry(reports && access.pilot.reports, { to: range?.today ?? route.today, title: "calendar.today", icon: CalendarDays, quick: "calendar.today" }),
    entry(reports, { to: range?.cashflow ?? (scope.branch ? `/app/finance/cashflow?branch=${scope.branch}` : "/app/finance/cashflow"),
      title: "fin.flow", icon: ArrowLeftRight, quick: "fin.money" }),
    entry(access.cash, { to: route.shifts, title: "cashShifts.title", icon: Vault, quick: "financePilot.cash" }),
    entry(reports, { to: route.debts, title: "financePilot.balances", icon: HandCoins }),
    entry(payments, { to: "/app/payments", title: "fin.payments", icon: CreditCard }),
  ]);
  add("fin.books", [
    entry((reports || access.directory) && payments, { to: "/app/finance/accounts", title: "financeAccounts.title", icon: Landmark }),
    entry((reports || access.directory) && payments, { to: "/app/finance/expenses/drafts", title: "fin.expenses", icon: ReceiptText }),
    entry((reports || access.directory) && payments, { to: "/app/finance/transfers/drafts", title: "fin.transfers", icon: ArrowLeftRight }),
    entry(reports, { to: route.journal, title: "fin.journal", icon: BookOpen }),
    entry(reports, { to: route.reconcile, title: "financeReconciliation.title", icon: CheckCheck }),
    entry(reports, { to: "/app/finance/periods", title: "financePeriods.title", icon: CalendarRange }),
  ]);
  add("fin.planning", [
    entry(settings, { to: "/app/finance/reports", title: "fin.reports", icon: Files }),
    entry(reports, { to: route.profit, title: "fin.profit", icon: ChartNoAxesCombined }),
    entry(access.materials, { to: route.costs, title: "fin.costs", icon: Package }),
    entry((reports || access.directory) && payments, { to: "/app/finance/budgets", title: "budget.title", icon: ChartColumn }),
    entry((reports || access.directory) && payments, { to: "/app/finance/payables", title: "fin.supply", icon: ShoppingBag }),
    entry(access.analytics, { to: "/app/analytics?tab=finance", title: "fin.analytics", icon: ChartPie }),
  ]);
  add("fin.team", [
    entry(access.kpi, { to: "/app/kpi/team", title: "teamKpi.title", icon: Users }),
    entry(access.personal && (!access.director || reports), { to: "/app/kpi/me", title: "personalKpi.title", icon: UserRound }),
    entry(access.kpi, { to: "/app/finance/kpi-preview", title: "fin.simulator", icon: Calculator }),
    entry(access.kpi, { to: "/app/kpi/rules", title: "fin.rules", icon: ListChecks }),
    entry(access.kpi, { to: "/app/kpi/accruals", title: "fin.accruals", icon: ChartColumn }),
    entry(access.payroll, { to: "/app/finance/payroll/terms", title: "payrollFixedTerms.title", icon: BriefcaseBusiness }, "fin.payrollRequired"),
  ]);
  add("fin.settings", [
    entry(access.sources, { to: route.sources, title: "fin.sources", icon: Cable }, "fin.accessRequired"),
    entry(settings && payments, { to: "/app/finance/settings/tariffs", title: "bankTariff.title", icon: Percent }),
    entry(access.taxes, { to: "/app/finance/settings/taxes", title: "taxRules.title", icon: Scale }),
    entry(reports && manage, { to: "/app/finance/migration", title: "fin.migration", icon: FileCheck2 }),
    entry(settings, { to: "/app/settings#finance-capabilities", title: "fin.capabilities", icon: Settings2 }),
  ]);
  return sections;
}

function FinanceNavigation({ sections, access, onNavigate }: {
  sections: Section[]; access: FinanceAccess; onNavigate?: () => void;
}) {
  const { t } = useI18n();
  const { pathname, search } = useLocation();
  const active = sections.find(section => section.items.some(item => item.active))?.title;
  const [expanded, setExpanded] = useState<string[]>([]);
  const [collapsed, setCollapsed] = useState(false);
  const root = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    setCollapsed(false);
    setExpanded(current => current.length ? [] : current);
  }, [active, pathname, search]);
  useLayoutEffect(() => {
    const link = root.current?.querySelector("a[aria-current]");
    if (!root.current || !link || onNavigate) return;
    const rail = root.current.getBoundingClientRect(), row = link.getBoundingClientRect();
    if (row.bottom > rail.bottom || row.top < rail.top) root.current.scrollTop += row.top - rail.top - 48;
  }, [active, onNavigate, expanded]);
  return <nav ref={root} className="fin-nav" aria-label={t("fin.sections")}>
    {access.menuFailed && <div className="fin-nav-retry">
      <span role="status">{t("fin.loadMenuError")}</span>
      <Button type="button" variant="secondary" isLoading={access.menuBusy} onClick={access.reloadMenu}>
        {t("common.retry")}
      </Button>
    </div>}
    {sections.map(({ title, items }) => {
      const open = active === title ? !collapsed : expanded.includes(title);
      return <div className="fin-nav-group" key={title}>
        <button type="button" aria-expanded={open} onClick={() => active === title ? setCollapsed(value => !value) : setExpanded(current =>
          current.includes(title) ? current.filter(key => key !== title) : [...current, title])}>
          {t(title)}<ChevronDown size={15} aria-hidden />
        </button>
        {open && items.map(({ to, title: name, icon: Icon, active, reason }) => reason ?
          <details className="fin-locked" key={name}>
            <summary className="platforma-focus-ring"><Icon size={17} aria-hidden />{t(name)}<LockKeyhole size={14} aria-label={t("fin.showReason")} /></summary>
            <p>{t(reason)}</p>
            {(reason === "fin.manualRequired" || reason === "fin.payrollRequired") &&
              <Link to="/app/settings#finance-capabilities" onClick={onNavigate}>{t("fin.capabilities")}</Link>}
          </details> :
          <Link key={name} to={to} aria-current={active ? "page" : undefined} onClick={onNavigate}>
            <Icon size={17} aria-hidden />{t(name)}
          </Link>)}
      </div>;
    })}
  </nav>;
}

type Selection = { scope: Scope; todayRange?: Scope };
const Applied = createContext<((selection?: Selection) => void) | null>(null);
const OpenMenu = createContext<() => void>(() => {});

// Only applied dates and branch cross workspace links. No client or financial data is persisted.
export function useFinanceScope(scope?: Scope, todayRange?: Scope) {
  const publish = useContext(Applied);
  const start = scope?.start, end = scope?.end, branch = scope?.branch;
  const from = todayRange?.start, to = todayRange?.end;
  useLayoutEffect(() => {
    if (!publish || !start || !end) return;
    publish({ scope: { start, end, branch }, todayRange: from && to ? { start: from, end: to, branch } : undefined });
    return () => publish();
  }, [publish, start, end, branch, from, to]);
}

export default function FinanceLayout({ page: embedded, children }: { page?: FinanceView; children: ReactNode }) {
  const current = financeView(useLocation());
  const page = embedded ?? current;
  const parent = useContext(Applied);
  const { business } = useActiveBusiness();
  const { user } = useAuth();
  if (parent || !page || !business || !user) return <>{children}</>;
  if (page === "capabilities" && !canOpenFinanceSettings(user, business.id)) return <>{children}</>;
  return <Frame key={business.id + ":" + user.id} page={page} business={business}>{children}</Frame>;
}

function Frame({ business, page, children }: { business: Business; page: FinanceView; children: ReactNode }) {
  const { t } = useI18n();
  const access = useFinanceAccess(business);
  const { setPageHeader } = usePageHeader();
  const [open, setOpen] = useState(false);
  const [selection, setSelection] = useState<Selection>();
  const { pathname } = useLocation();
  const header = t("financePilot.title");
  const embedded = page === "analytics" || page === "capabilities";
  const day = dateInTimeZone(new Date(), business.timezone);
  const view = page === "today" && !access.pilot.reports ? "cashflow" : page;
  const sections = financeSections(view, selection?.scope ?? presetDates(day, "month"), access, selection?.todayRange);
  useEffect(() => {
    if (embedded) return;
    setPageHeader({ title: header });
    return () => setPageHeader(null);
  }, [setPageHeader, header, embedded]);
  useEffect(() => { setOpen(false); }, [pathname, view]);
  const testId = view === "overview" ? "finance-overview" :
    view === "cashflow" || view === "today" ? "finance-cashflow" : undefined;
  return <div className="fin-shell" data-page={view}>
    <aside className="fin-rail"><FinanceNavigation sections={sections} access={access} /></aside>
    <section className="fin-content" data-testid={testId}>
      <Applied.Provider value={setSelection}>
        <OpenMenu.Provider value={() => setOpen(true)}>{children}</OpenMenu.Provider>
      </Applied.Provider>
    </section>
    <nav className="fin-bottom" aria-label={t("fin.sections")}>
      {sections.flatMap(section => section.items).map(({ quick, active, to, icon: Icon }) => quick &&
        <Link key={quick} to={to} aria-current={active ? "page" : undefined}>
          <Icon size={19} aria-hidden />{t(quick)}
        </Link>)}
      <button type="button" onClick={() => setOpen(true)} aria-haspopup="dialog"><Menu size={19} />{t("mobile.more")}</button>
    </nav>
    <Dialog title={t("fin.sections")} open={open} onClose={() => setOpen(false)} backdropBlur={false} size="sm">
      <FinanceNavigation sections={sections} access={access} onNavigate={() => setOpen(false)} />
    </Dialog>
  </div>;
}

export function FinanceHeading({ title, subtitle, children }: {
  title: ReactNode; subtitle?: ReactNode; children?: ReactNode;
}) {
  const showMenu = useContext(OpenMenu);
  const { t } = useI18n();
  return <div className="fin-heading">
    <div className="fin-heading-title"><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>
    <Button variant="secondary" className="fin-tablet-menu" onClick={showMenu}>
      <Menu size={17} aria-hidden />{t("fin.sections")}
    </Button>
    {children}
  </div>;
}

export function FinanceWorkspace({ scope, todayRange, title, subtitle, tools, children }: {
  scope: Scope; todayRange?: Scope; title: string; subtitle?: string; tools: ReactNode; children: ReactNode;
}) {
  useFinanceScope(scope, todayRange);
  return <><FinanceHeading title={title} subtitle={subtitle}>{tools}</FinanceHeading>{children}</>;
}
