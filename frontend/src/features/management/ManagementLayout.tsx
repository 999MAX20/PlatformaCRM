import { CalendarDays, DoorOpen, GitBranch, List, Package, Users } from "lucide-react";
import type { ReactNode } from "react";
import { NavLink, useNavigate, useSearchParams } from "react-router";
import { Select } from "../../components/ui/Select";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { useAuth } from "../auth/AuthProvider";
import { hasPermission, stockSources } from "../../lib/permissions";
import { cn } from "../../lib/cn";
import { useI18n } from "../../lib/i18n";
import "./management.css";

export type ManagementSection = "services" | "staff" | "resources" | "branches" | "working-hours" | "shifts" | "stock";
export const managementSections = [
  { id: "services", key: "nav.services", icon: List },
  { id: "staff", key: "management.specialists", icon: Users },
  { id: "resources", key: "management.rooms", icon: DoorOpen },
  { id: "branches", key: "branches.title", icon: GitBranch },
  { id: "working-hours", key: "nav.workingHours", icon: CalendarDays },
  { id: "shifts", key: "management.shifts", icon: CalendarDays },
  { id: "stock", key: "management.stock.title", icon: Package },
] as const;

export function ManagementLayout({ section, children }: { section: ManagementSection; children: ReactNode }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { business } = useActiveBusiness();
  const { user } = useAuth();
  const stock = stockSources(user, business?.id);
  const visibleSections = managementSections.filter(({ id }) => id === "stock"
    ? stock.internal || stock.external
    : (id !== "shifts" || business?.business_type === "dentistry") && hasPermission(
    user, business?.id, id === "services" ? "clinic_services" : id === "working-hours" || id === "shifts" ? "clinic_schedule" : "settings",
    business?.business_type === "dentistry" ? "update" : "view",
  ));
  const [params] = useSearchParams();
  const branch = params.get("branch");
  const destination = (id: string) => `/app/business/${id}${branch && id !== "stock" ? `?branch=${encodeURIComponent(branch)}` : ""}`;
  return <div className="management-layout grid min-w-0 gap-5 py-4 lg:grid-cols-[clamp(9.75rem,12vw,11rem)_minmax(0,1fr)] lg:gap-5" data-testid="management-workspace">
    <aside className="management-sidebar hidden border-r border-platforma-border pr-3 lg:block">
      <nav aria-label={t("business.navigationLabel")} className="space-y-1">
        {visibleSections.map(({ id, key, icon: Icon }) => <NavLink key={id} to={destination(id)}
          className={({ isActive }) => cn("platforma-focus-ring flex min-h-11 items-center gap-2.5 rounded-control px-2 py-2 text-sm font-medium",
            isActive ? "bg-brand-50 text-brand-700" : "text-platforma-subtle hover:bg-surface-hover hover:text-platforma-text")}>
          <Icon size={18} aria-hidden="true" className="shrink-0" /><span>{t(key)}</span>
        </NavLink>)}
      </nav>
    </aside>
    <div className="management-main min-w-0">
      <div className="mb-5 lg:hidden"><Select label={t("management.section")} value={section}
        options={visibleSections.map(item => ({ value: item.id, label: t(item.key) }))}
        onChange={event => navigate(destination(event.target.value))} /></div>
      {children}
    </div>
  </div>;
}
