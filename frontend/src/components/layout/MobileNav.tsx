import { receptionPath, useReceptionAccess } from "../../features/medical/useReceptionAccess";
import { Home, CalendarDays, MessageSquareText, MoreHorizontal, Users, UserCheck, X } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { NavLink } from "react-router";

import { cn } from "../../lib/cn";
import { inboxApi } from "../../api/inbox";
import { hasPermission } from "../../lib/permissions";
import { useI18n } from "../../lib/i18n";
import { realtimeIntervals, realtimeQueryOptions } from "../../lib/realtime";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { useAuth } from "../../features/auth/AuthProvider";
import { Button } from "../ui/Button";
import { Drawer } from "../ui/Overlay";
import { Sidebar } from "./Sidebar";
import { useDentalWorkspace, usePatientRoute } from "../../features/medical/PatientWorkspaceScope";

export const mobileNavigationDrawerId = "mobile-navigation-drawer";

const bottomItems = [
  { to: "/app/dashboard", label: "mobile.home", icon: Home },
  { to: "/app/appointments", label: "appointments.title", icon: CalendarDays, resource: "appointments" },
  { to: "/app/clients", label: "nav.clients", icon: Users, resource: "clients" },
  { to: "/app/conversations", label: "nav.conversations", icon: MessageSquareText, resource: "conversations" },
];

export function MobileNav({ open, onOpen, onClose }: { open: boolean; onOpen: () => void; onClose: () => void }) {
  const { t } = useI18n();
  const patientPath = usePatientRoute();
  const dental = useDentalWorkspace();
  const { user } = useAuth();
  const { business } = useActiveBusiness();
  const reception = useReceptionAccess();
  const navigation = reception.allowed && !dental
    ? [{ to: receptionPath, label: "medical.reception.workspace", icon: UserCheck, resource: undefined }, ...bottomItems.slice(1)]
    : bottomItems;
  const visibleBottomItems = navigation.filter((item) => {
    const resource = dental && item.to === "/app/dashboard" ? "appointments" : item.resource;
    return !resource || hasPermission(user, business?.id, resource);
  })
    .map(item => ({ ...item, to: patientPath(item.to) }));
  const inboxSummary = useQuery({
    queryKey: ["inbox-summary", business?.id],
    queryFn: () => inboxApi.getSummary(business?.id),
    enabled: Boolean(user) && Boolean(business?.id) && hasPermission(user, business?.id, "conversations"),
    refetchInterval: realtimeIntervals.inboxConversationsMs,
    ...realtimeQueryOptions,
  });
  const unreadMessages = inboxSummary.data?.unread_messages ?? inboxSummary.data?.unread ?? 0;

  return (
    <>
      <Drawer
        id={mobileNavigationDrawerId}
        open={open}
        onClose={onClose}
        ariaLabel={t("mobile.more")}
        side="left"
        size="custom"
        testId="mobile-navigation-drawer"
        backdropClassName="lg:hidden"
        className="relative max-w-[min(390px,94vw)] rounded-none border-y-0 border-l-0 lg:hidden"
      >
        <div className="absolute right-3 top-3 z-[90]">
          <Button
            variant="secondary"
            className="h-11 w-11 rounded-full border border-platforma-border bg-surface-card px-0 shadow-premium"
            onClick={onClose}
            aria-label={t("sidebar.collapse")}
          >
            <X aria-hidden="true" size={22} strokeWidth={2.2} />
          </Button>
        </div>
        <Sidebar forceVisible mobileDrawer onNavigate={onClose} />
      </Drawer>

      <nav className="fixed inset-x-2 bottom-2 z-[60] grid auto-cols-fr grid-flow-col rounded-card border border-platforma-border bg-surface-card/[0.96] p-1 pb-[max(0.25rem,env(safe-area-inset-bottom))] shadow-premium backdrop-blur-2xl lg:hidden">
        {visibleBottomItems.slice(0, 4).map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === "/app/dashboard"}
              className={({ isActive }) =>
                cn(
                  "platforma-focus-ring flex min-h-14 flex-col items-center justify-center gap-1 rounded-control px-0.5 py-2 text-center text-[10px] font-semibold leading-none transition active:scale-[0.98]",
                  isActive
                    ? "bg-brand-50 text-brand-700 shadow-xs ring-1 ring-brand-100"
                    : "text-platforma-faint",
                )
              }
            >
              <span className="relative">
                <Icon size={26} strokeWidth={2.35} />
                {item.to === "/app/conversations" && unreadMessages ? (
                  <span className="absolute -right-3 -top-2 min-w-5 rounded-full bg-[var(--color-danger-fill)] px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white ring-2 ring-surface">
                    {unreadMessages > 99 ? "99+" : unreadMessages}
                  </span>
                ) : null}
              </span>
              <span className="max-w-full break-words">{t(item.label)}</span>
            </NavLink>
          );
        })}
        <button
          type="button"
          onClick={onOpen}
          aria-label={t("mobile.more")}
          aria-controls={mobileNavigationDrawerId}
          aria-expanded={open}
          data-testid="bottom-mobile-menu-trigger"
          className={cn(
            "platforma-focus-ring flex min-h-14 flex-col items-center justify-center gap-1 rounded-control px-0.5 py-2 text-center text-[10px] font-semibold leading-none transition hover:bg-surface-hover hover:text-platforma-text active:scale-[0.98]",
            open
              ? "bg-brand-50 text-brand-700 shadow-xs ring-1 ring-brand-100"
              : "text-platforma-faint",
          )}
        >
          <MoreHorizontal size={26} strokeWidth={2.35} />
          <span className="max-w-full break-words">{t("mobile.more")}</span>
        </button>
      </nav>
    </>
  );
}
