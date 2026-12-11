import { merchantNavigationItem, routeMetadata } from "../../app/routeMetadata";
import {
  BarChart3,
  Building2,
  CalendarDays,
  Bot,
  ChevronDown,
  Clock3,
  FileText,
  Home,
  ListChecks,
  LifeBuoy,
  MessageSquareText,
  Megaphone,
  Settings,
  Users,
  Wallet,
  UserCheck,
} from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, NavLink, useLocation } from "react-router";

import platformaCrmLogo from "../../assets/platforma-crm-logo.png";
import { useAuth } from "../../features/auth/AuthProvider";
import { inboxApi } from "../../api/inbox";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { useFinancePilotAccess } from "../../hooks/useFinancePilotAccess";
import { cn } from "../../lib/cn";
import { financeToday } from "../../lib/financePilot";
import { useI18n } from "../../lib/i18n";
import { canOpenAIAgents, canOpenOutreach, canOpenSettings, hasPermission, stockSources } from "../../lib/permissions";
import { realtimeIntervals, realtimeQueryOptions } from "../../lib/realtime";
import { useTemplateAccess } from "../../features/medical/templates/useTemplateAccess";
import { useDentalWorkspace, usePatientRoute } from "../../features/medical/PatientWorkspaceScope";
import { useCredentialAccess } from "../../features/medical/credentials/useCredentialAccess";
import { useAssistantAccess } from "../../features/medical/useAssistantAccess";
import { receptionPath, useReceptionAccess } from "../../features/medical/useReceptionAccess";

type SidebarItem = {
  to?: string;
  activePrefix?: string;
  label: string;
  icon: typeof Home;
  resource?: string;
  action?: string;
  children?: SidebarItem[];
};

type SidebarSection = {
  id: string;
  titleKey: string;
  items: SidebarItem[];
};

const desktopSections = [
  {
    id: "work",
    titleKey: "nav.workspace",
    items: [
      merchantNavigationItem("dashboard", Home),
      merchantNavigationItem("appointments", CalendarDays),
      merchantNavigationItem("calendar", CalendarDays),
      merchantNavigationItem("clients", Users),
      merchantNavigationItem("documents", FileText),
      merchantNavigationItem("tasks", ListChecks),
      merchantNavigationItem("conversations", MessageSquareText),
      merchantNavigationItem("outreach", Megaphone),
      merchantNavigationItem("aiAgents", Bot),
      merchantNavigationItem("business", Building2),
      merchantNavigationItem("analytics", BarChart3),
      merchantNavigationItem("timeline", Clock3),
      merchantNavigationItem("settings", Settings),
      merchantNavigationItem("support", LifeBuoy),
    ],
  },
] satisfies SidebarSection[];

const mobileDrawerSections = [
  {
    id: "operations",
    titleKey: "nav.operations",
    items: [
      merchantNavigationItem("dashboard", Home),
      merchantNavigationItem("appointments", CalendarDays),
      merchantNavigationItem("calendar", CalendarDays),
      merchantNavigationItem("clients", Users),
      merchantNavigationItem("documents", FileText),
      merchantNavigationItem("tasks", ListChecks),
      merchantNavigationItem("conversations", MessageSquareText),
      merchantNavigationItem("outreach", Megaphone),
      merchantNavigationItem("aiAgents", Bot),
      merchantNavigationItem("business", Building2),
      merchantNavigationItem("analytics", BarChart3),
      merchantNavigationItem("timeline", Clock3),
      merchantNavigationItem("settings", Settings),
      merchantNavigationItem("support", LifeBuoy),
    ],
  },
] satisfies SidebarSection[];

function isItemActive(pathname: string, to?: string) {
  if (!to) return false;
  return pathname === to || pathname.startsWith(`${to}/`);
}

function isSidebarItemVisible(item: SidebarItem, user: ReturnType<typeof useAuth>["user"], businessId?: number, templateAccess = false, dental = false): boolean {
  if (item.to === routeMetadata.colleagueData.path) return dental && user?.capabilities?.[String(businessId)]?.colleague_data === true;
  if (item.to === "/app/business") {
    const stock = stockSources(user, businessId);
    return stock.internal || stock.external || ["settings", "clinic_services", "clinic_schedule"].some(resource =>
      hasPermission(user, businessId, resource, dental ? "update" : "view"));
  }
  if (dental && item.to === routeMetadata.dashboard.path) return hasPermission(user, businessId, "appointments");
  if (item.to === "/app/settings") return canOpenSettings(user, businessId, templateAccess);
  if (item.to === "/app/ai-agents") return canOpenAIAgents(user, businessId, dental);
  if (item.to === routeMetadata.outreach.path) return canOpenOutreach(user, businessId);
  if (item.resource && !hasPermission(user, businessId, item.resource, item.action)) return false;
  if (!item.children?.length) return true;
  return item.children.some((child) => isSidebarItemVisible(child, user, businessId, templateAccess, dental));
}

function filterSidebarItem(item: SidebarItem, user: ReturnType<typeof useAuth>["user"], businessId?: number, templateAccess = false, dental = false): SidebarItem | null {
  if (!isSidebarItemVisible(item, user, businessId, templateAccess, dental)) return null;
  if (!item.children?.length) return item;
  const children = item.children.map((child) => filterSidebarItem(child, user, businessId, templateAccess, dental)).filter(Boolean) as SidebarItem[];
  return children.length ? { ...item, children } : null;
}

export function Sidebar({
  expanded = false,
  forceVisible = false,
  mobileDrawer = false,
  onDesktopMouseEnter,
  onDesktopMouseLeave,
  onNavigate,
}: {
  expanded?: boolean;
  forceVisible?: boolean;
  mobileDrawer?: boolean;
  onDesktopMouseEnter?: () => void;
  onDesktopMouseLeave?: () => void;
  onNavigate?: () => void;
}) {
  const { t } = useI18n();
  const patientPath = usePatientRoute();
  const dental = useDentalWorkspace();
  const queryClient = useQueryClient();
  const location = useLocation();
  const { user } = useAuth();
  const { business } = useActiveBusiness();
  const prefetchScope = user && business ? `${user.id}:${business.id}` : null;
  const activePrefetchScope = useRef<string | null>(null);
  useLayoutEffect(() => {
    activePrefetchScope.current = prefetchScope;
    return () => { activePrefetchScope.current = null; };
  }, [prefetchScope]);
  const prefetch = (path?: string) => {
    if (!path || !business || !prefetchScope) return;
    // Speculative loading must never prevent navigation when a chunk is unavailable.
    void import("../../lib/prefetch")
      .then(({ prefetchRouteData }) => {
        if (activePrefetchScope.current === prefetchScope) prefetchRouteData(path, queryClient, business.id);
      })
      .catch(() => {});
  };
  const financeAccess = useFinancePilotAccess(user, business);
  const financePath = financeAccess.reports ? financeToday : financeAccess.cash ? "/app/finance/shifts" : undefined;
  const templates = useTemplateAccess();
  const credentials = useCredentialAccess();
  const assistant = useAssistantAccess();
  const reception = useReceptionAccess();
  const inboxSummary = useQuery({
    queryKey: ["inbox-summary", business?.id],
    queryFn: () => inboxApi.getSummary(business?.id),
    enabled: Boolean(user) && Boolean(business?.id) && hasPermission(user, business?.id, "conversations"),
    refetchInterval: realtimeIntervals.inboxConversationsMs,
    ...realtimeQueryOptions,
  });
  const unreadMessages = inboxSummary.data?.unread_messages ?? inboxSummary.data?.unread ?? 0;
  const isExpanded = forceVisible || expanded;
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({ "nav.channels": true, "nav.control": true });
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [canScrollDown, setCanScrollDown] = useState(false);

  useLayoutEffect(() => {
    const viewport = scrollRef.current;
    const content = contentRef.current;
    if (!viewport || !content) return;

    const updateScrollHint = () => setCanScrollDown(
      viewport.clientHeight > 0 && viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop > 1,
    );
    const observer = new ResizeObserver(updateScrollHint);
    observer.observe(viewport);
    observer.observe(content);
    viewport.addEventListener("scroll", updateScrollHint, { passive: true });
    updateScrollHint();
    return () => {
      observer.disconnect();
      viewport.removeEventListener("scroll", updateScrollHint);
    };
  }, []);

  const documentAccess = user?.capabilities?.[String(business?.id)]?.medical_workspace;
  const canOpenDocuments = dental && Boolean(documentAccess?.record_registry || documentAccess?.form_057);
  const visibleGroups = useMemo(
    () =>
      (mobileDrawer ? mobileDrawerSections : desktopSections)
        .map((group, index) => ({
          ...group,
          items: ([...(index === 0 && reception.allowed && !dental ? [{ to: receptionPath, label: "medical.reception.workspace", icon: UserCheck }] : []), ...group.items] as SidebarItem[])
            .filter(item => (canOpenDocuments || item.to !== routeMetadata.documents.path)
              && (!reception.allowed || dental || item.to !== routeMetadata.dashboard.path)
              && (!dental || item.to !== routeMetadata.calendar.path))
            .flatMap((item): SidebarItem[] => item.to === routeMetadata.analytics.path && financePath
              ? [{ to: financePath, activePrefix: "/app/finance", label: "financePilot.title", icon: Wallet }, item] : [item])
            .flatMap((item): SidebarItem[] => index === 0 && dental && reception.allowed && item.to === routeMetadata.dashboard.path
              ? [item, { to: receptionPath, label: "medical.reception.workspace", icon: UserCheck }] : [item])
            .flatMap((item): SidebarItem[] => item.to === "/app/appointments"
              ? [item, merchantNavigationItem("colleagueData", Users),
                ...(assistant.allowed ? [{ to: "/app/medical/assistants", label: "medical.assistants.mine", icon: UserCheck }] : [])]
              : [item])
            .map(item => ({ ...item, to: item.to ? patientPath(item.to) : item.to }))
            .map(item => filterSidebarItem(item, user, business?.id, templates.allowed || credentials.allowed, dental)).filter(Boolean) as SidebarItem[],
        }))
        .filter((group) => group.items.length),
    [business?.id, mobileDrawer, user, templates.allowed, credentials.allowed, assistant.allowed, reception.allowed, patientPath, dental, canOpenDocuments, financePath],
  );
  return (
    <aside
      data-testid={forceVisible ? "mobile-sidebar" : "desktop-sidebar"}
      onMouseEnter={forceVisible ? undefined : onDesktopMouseEnter}
      onMouseLeave={forceVisible ? undefined : onDesktopMouseLeave}
      className={cn(
        "relative z-[60] shrink-0 border-r border-platforma-border bg-surface-card transition-[width,box-shadow,background-color,backdrop-filter] duration-200 ease-out",
        forceVisible && "h-dvh max-h-dvh w-[min(360px,94vw)] bg-surface-card shadow-premium",
        !forceVisible && cn(
          "hidden bg-surface-card/[0.92] backdrop-blur-2xl lg:fixed lg:inset-y-0 lg:left-0 lg:block",
          isExpanded ? "lg:w-[224px] lg:bg-surface-card lg:shadow-panel lg:backdrop-blur-2xl" : "lg:w-16",
        ),
        !forceVisible && "hidden lg:block",
      )}
    >
      <div className="flex h-full min-h-0 flex-col pb-[max(4.5rem,env(safe-area-inset-bottom))]">
        <div className={cn("flex h-[4.5rem] shrink-0 items-center justify-center", mobileDrawer && "pr-16")}>
          <Link
            to={dental ? "/app" : reception.allowed ? receptionPath : "/app/dashboard"}
            onClick={onNavigate}
            aria-label="PlatformaCRM"
            className={cn("platforma-focus-ring flex items-center justify-center overflow-hidden rounded-control", isExpanded ? "w-[184px] max-w-full" : "h-10 w-8")}
          >
            {isExpanded ? (
              <img src={platformaCrmLogo} alt="" width={4096} height={1366} className="block h-auto w-full" />
            ) : (
              <svg viewBox="64 288 416 512" className="h-10 w-8" aria-hidden="true">
                <image href={platformaCrmLogo} width="4096" height="1366" />
              </svg>
            )}
          </Link>
        </div>
        <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-1.5 no-scrollbar">
          <div ref={contentRef} className="space-y-2">
          {visibleGroups.map((group) => {
            return (
            <section key={group.id}>
              {mobileDrawer ? <div
                className="mb-1 flex min-h-7 w-full items-center justify-between rounded-control px-3 text-left text-[10px] font-semibold text-platforma-faint transition-colors hover:bg-surface-hover hover:text-platforma-subtle"
              >
                <span>{t(group.titleKey)}</span>
              </div> : null}

              <nav className="space-y-0.5">
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const childActive = item.children?.some((child) => isItemActive(location.pathname, child.to)) || false;
                  const active = isItemActive(location.pathname, item.activePrefix || item.to) || childActive;
                  const hasChildren = Boolean(item.children?.length);
                  const childrenOpen = Boolean(openGroups[item.label] || childActive);

                  if (hasChildren) {
                    return (
                      <div key={item.label}>
                        <button
                          type="button"
                          onClick={() => setOpenGroups((value) => ({ ...value, [item.label]: !childrenOpen }))}
                          title={t(item.label)}
                          className={cn(
                            "platforma-focus-ring group relative flex min-h-10 w-full items-center gap-2 rounded-control border-l-2 border-transparent px-3 py-2 text-xs font-semibold text-platforma-subtle transition-colors duration-150",
                            !isExpanded && "justify-center px-0",
                            "hover:bg-brand-50 hover:text-platforma-text",
                            active && "border-[var(--platforma-brand-content)] bg-brand-50 text-platforma-text",
                          )}
                        >
                          <span
                            className={cn(
                              "grid h-5 w-5 shrink-0 place-items-center text-platforma-faint transition-colors",
                              active && "text-brand-700",
                              !active && "group-hover:text-platforma-text",
                            )}
                          >
                            <Icon size={18} strokeWidth={2.1} />
                          </span>
                          <span className={cn("min-w-0 truncate text-left transition-opacity duration-150", isExpanded ? "opacity-100" : "hidden opacity-0")}>{t(item.label)}</span>
                          {!isExpanded ? <span className="sr-only">{t(item.label)}</span> : null}
                          {isExpanded ? <ChevronDown size={16} className={cn("ml-auto text-platforma-faint transition-transform", childrenOpen && "rotate-180")} /> : null}
                        </button>
                        {isExpanded && childrenOpen ? (
                          <div className="ml-6 mt-1 space-y-0.5 border-l border-platforma-border pl-2">
                            {item.children?.map((child) => {
                              const ChildIcon = child.icon;
                              const childIsActive = isItemActive(location.pathname, child.to);
                              return child.to ? (
                                <NavLink
                                  key={child.to}
                                  to={child.to}
                                  onClick={onNavigate}
                                  onMouseEnter={() => prefetch(child.to)}
                                  onFocus={() => prefetch(child.to)}
                                  title={t(child.label)}
                                  className={cn(
                                    "platforma-focus-ring group relative flex min-h-9 items-center gap-2 rounded-control px-2.5 py-1.5 text-xs font-semibold text-platforma-subtle transition-colors duration-150",
                                    "hover:bg-brand-50 hover:text-platforma-text",
                                    childIsActive && "bg-brand-50 text-platforma-text ring-1 ring-brand-100",
                                  )}
                                >
                                  <ChildIcon size={16} strokeWidth={2.1} className={cn("shrink-0 text-platforma-faint", childIsActive && "text-brand-700")} />
                                  <span className="min-w-0 truncate">{t(child.label)}</span>
                                </NavLink>
                              ) : null;
                            })}
                          </div>
                        ) : null}
                      </div>
                    );
                  }

                  return (
                    <NavLink
                      key={item.to}
                      to={item.to!}
                      end={item.to === "/app/dashboard"}
                      onClick={onNavigate}
                      onMouseEnter={() => prefetch(item.to)}
                      onFocus={() => prefetch(item.to)}
                      title={t(item.label)}
                      className={cn(
                        "platforma-focus-ring group relative flex min-h-10 items-center gap-2 rounded-control border-l-2 border-transparent px-3 py-2 text-xs font-semibold text-platforma-subtle transition-colors duration-150",
                        !isExpanded && "justify-center px-0",
                        "hover:bg-brand-50 hover:text-platforma-text",
                        active && "border-[var(--platforma-brand-content)] bg-brand-50 text-platforma-text",
                      )}
                    >
                      <span
                        className={cn(
                          "grid h-5 w-5 shrink-0 place-items-center text-platforma-faint transition-colors",
                          active && "text-brand-700",
                          !active && "group-hover:text-platforma-text",
                        )}
                      >
                        <Icon size={18} strokeWidth={2.1} />
                      </span>
                      <span className={cn("min-w-0 truncate transition-opacity duration-150", isExpanded ? "opacity-100" : "hidden opacity-0")}>{t(item.label)}</span>
                      {!isExpanded ? <span className="sr-only">{t(item.label)}</span> : null}
                      {item.to === "/app/conversations" && unreadMessages ? (
                        <span className={cn("min-w-5 rounded-full bg-[var(--color-danger-fill)] px-1.5 py-0.5 text-center text-[10px] font-semibold leading-none text-white shadow-xs", isExpanded ? "ml-auto" : "absolute right-1 top-1 px-1")}>
                          {unreadMessages > 99 ? "99+" : unreadMessages}
                        </span>
                      ) : active && isExpanded ? <span className="ml-auto h-2 w-2 rounded-full bg-[var(--platforma-brand-content)]" /> : null}
                    </NavLink>
                  );
                })}
              </nav>
            </section>
            );
          })}

          </div>
        </div>
        {canScrollDown ? (
          <div aria-hidden="true" data-testid="sidebar-scroll-hint" className="pointer-events-none absolute inset-x-0 bottom-[max(4.5rem,env(safe-area-inset-bottom))] flex h-8 translate-y-full items-center justify-center text-platforma-subtle">
            <ChevronDown size={20} strokeWidth={2} />
          </div>
        ) : null}
      </div>
    </aside>
  );
}
