import {
  lazy,
  memo,
  Profiler,
  Suspense,
  useEffect,
  useMemo,
  useState,
  type ProfilerOnRenderCallback,
} from "react";
import { Outlet, useLocation } from "react-router";

import { Header } from "./Header";
import { MobileNav } from "./MobileNav";
import { PageHeaderContext, type PageHeaderConfig } from "./PageHeaderContext";
import { Sidebar } from "./Sidebar";
import { PurchasePrompt } from "../../features/procurement/PurchasePrompt";
const FinanceLayout = lazy(() => import("../../features/analytics/finance/FinanceWorkspace"));
const CommandPalette = lazy(() => import("./CommandPalette").then((module) => ({ default: module.CommandPalette })));

const WorkspaceOutlet = memo(function WorkspaceOutlet() {
  return <Outlet />;
});

function MeasuredWorkspaceOutlet() {
  const onRender = (
    window as typeof window & {
      __PLATFORMA_RUNTIME_PROFILER__?: ProfilerOnRenderCallback;
    }
  ).__PLATFORMA_RUNTIME_PROFILER__;

  if (!onRender) return <WorkspaceOutlet />;

  return (
    <Profiler id="workspace-outlet" onRender={onRender}>
      <WorkspaceOutlet />
    </Profiler>
  );
}

function DesktopSidebar() {
  const [sidebarExpanded, setSidebarExpanded] = useState(false);

  return (
    <>
      <Sidebar
        expanded={sidebarExpanded}
        onDesktopMouseEnter={() => setSidebarExpanded(true)}
        onDesktopMouseLeave={() => setSidebarExpanded(false)}
      />
      <div className="hidden w-16 shrink-0 lg:block" aria-hidden="true" />
    </>
  );
}

function WorkspaceNavigation({
  pageHeader,
}: {
  pageHeader: PageHeaderConfig | null;
}) {
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <>
      <MobileNav
        open={menuOpen}
        onOpen={() => setMenuOpen(true)}
        onClose={() => setMenuOpen(false)}
      />
      <Header
        menuOpen={menuOpen}
        onMenuClick={() => setMenuOpen(true)}
        pageHeader={pageHeader}
      />
    </>
  );
}

function CommandPaletteController() {
  const [commandOpen, setCommandOpen] = useState(false);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCommandOpen(true);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  if (!commandOpen) return null;

  return (
    <Suspense fallback={null}>
      <CommandPalette onClose={() => setCommandOpen(false)} />
    </Suspense>
  );
}

export function AppLayout() {
  const [pageHeader, setPageHeader] = useState<PageHeaderConfig | null>(null);
  const location = useLocation();
  const financeRoute = /^\/app\/(?:finance|kpi|payments)(?:\/|$)/.test(location.pathname);
  const financeTab = (/^\/app\/analytics\/?$/.test(location.pathname) && new URLSearchParams(location.search).get("tab") === "finance")
    || (/^\/app\/settings\/?$/.test(location.pathname) && location.hash === "#finance-capabilities");
  // Keep the rail mounted when entering a shared tab from Finance. When switching
  // sections inside Settings, keep its parent mounted instead, including unsaved drafts.
  const [fromFinance, setFromFinance] = useState(financeRoute || financeTab);
  if (!financeTab && fromFinance !== financeRoute) setFromFinance(financeRoute);
  const insideFinance = financeRoute || (financeTab && fromFinance);
  const usesFinanceTheme = insideFinance || financeTab || /^\/app\/(?:loyalty|business\/stock)(?:\/|$)/.test(location.pathname);
  const isInboxWorkspace = /^\/app\/(?:conversations|inbox)(?:\/|$)/.test(location.pathname);
  const isManagementWorkspace = /^\/app\/business(?:\/(?:services|staff|resources|branches|working-hours|shifts|stock))?\/?$/.test(location.pathname);
  const pageHeaderActions = useMemo(() => ({ setPageHeader }), []);
  const usesWideCrmWorkspace = /^\/app\/(leads|deals|ai-agents)(?:\/|$)/.test(
    location.pathname,
  );
  const isAgentWorkspace = /^\/app\/ai-agents(?:\/|$)/.test(location.pathname);
  const usesEdgeToEdgeCrm = /^\/app\/(leads|deals)\/?$/.test(location.pathname) || isAgentWorkspace;
  const aiAgentWorkspaceKey = location.pathname.match(/^\/app\/ai-agents(?:\/[^/]+)?/)?.[0];
  const inboxWorkspaceKey = /^\/(?:app\/)?(?:conversations|inbox)(?:\/|$)/.test(location.pathname) ? "inbox" : undefined;
  const documentsWorkspaceKey = location.pathname.match(/^\/app\/documents(?:\/|$)/) ? "/app/documents" : undefined;
  const workspaceAnimationKey = inboxWorkspaceKey || aiAgentWorkspaceKey || documentsWorkspaceKey || (isManagementWorkspace ? "/app/business" : location.pathname);

  return (
    <div data-finance-theme-workspace={usesFinanceTheme ? "" : undefined} className="min-h-screen bg-surface text-ink [--app-header-height:57px] lg:[--app-header-height:49px] [--account-content-width:min(960px,calc(100vw_-_2rem))] [--global-search-width:calc(var(--account-content-width)*0.5)] sm:[--account-content-width:min(960px,calc(100vw_-_3rem))] lg:[--account-content-width:min(960px,calc(100vw_-_7rem))]">
      <PageHeaderContext.Provider value={pageHeaderActions}>
        <div className="relative flex min-h-screen">
          <DesktopSidebar />
          <div className={`flex min-w-0 flex-1 flex-col ${isInboxWorkspace ? "" : usesEdgeToEdgeCrm ? "pb-[calc(5.5rem+env(safe-area-inset-bottom))]" : "pb-28"} lg:pb-0`}>
            <WorkspaceNavigation pageHeader={pageHeader} />
            <main
              data-workspace-content
              data-management-route={isManagementWorkspace ? "" : undefined}
              key={insideFinance ? "/app/finance" : workspaceAnimationKey}
              className={`animate-fade-in mx-auto w-full flex-1 ${isInboxWorkspace ? "[--inbox-mobile-nav:calc(4.375rem_+_max(0.25rem,env(safe-area-inset-bottom)))] lg:[--inbox-mobile-nav:0px] min-h-0 overflow-hidden pb-[var(--inbox-mobile-nav)] pt-[var(--app-header-height)] max-w-none" : `${usesEdgeToEdgeCrm ? "pt-[var(--app-header-height)]" : `px-4 pb-4 sm:px-6 sm:pb-6 ${isManagementWorkspace ? "lg:px-5" : "lg:px-6"} ${pageHeader?.activeFilters ? "pt-[calc(var(--app-header-height)+2.5rem)]" : "pt-[calc(var(--app-header-height)+0.5rem)]"}`} ${usesWideCrmWorkspace || isManagementWorkspace ? "max-w-none" : "max-w-[1440px]"}`}`}
            >
              {insideFinance ? <Suspense fallback={null}>
                <FinanceLayout><MeasuredWorkspaceOutlet /></FinanceLayout>
              </Suspense> : <MeasuredWorkspaceOutlet />}
            </main>
          </div>
        </div>
      </PageHeaderContext.Provider>
      <CommandPaletteController />
      <PurchasePrompt />
    </div>
  );
}
