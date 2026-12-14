import { lazy, Suspense, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { SectionForbidden } from "../../app/routeGuards";
import { getSectionErrorScene, useSectionQueriesFailure } from "../../components/ui/SectionReadFailure";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { Tabs } from "../../components/ui/Tabs";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { cn } from "../../lib/cn";
import { useI18n } from "../../lib/i18n";
import { hasPermission } from "../../lib/permissions";
import { useAuth } from "../auth/AuthProvider";
import type { ClinicHomeWorkspace } from "./clinicHomePath";
import { useAssistantAccess } from "./useAssistantAccess";
import { useReceptionAccess } from "./useReceptionAccess";

const AssistantAppointments = lazy(() => import("./AssistantAppointmentsPage").then(module => ({ default: module.AssistantAppointments })));
const ReceptionQueue = lazy(() => import("./ReceptionQueuePage").then(module => ({ default: module.ReceptionQueue })));
const DentalCalendarHome = lazy(() => import("../calendar/DentalCalendarHome"));

export default function ClinicHome({ schedule, dental }: { schedule: ReactNode; dental: boolean }) {
  const { t } = useI18n();
  const { user } = useAuth();
  const { business } = useActiveBusiness();
  const [params, setParams] = useSearchParams();
  const reception = useReceptionAccess();
  const assistant = useAssistantAccess();
  const canViewAppointments = hasPermission(user, business?.id, "appointments");
  const requested = params.get("workspace");
  const requestedAccess = requested === "reception" ? reception : requested === "assistant" ? assistant : null;
  const options: { value: ClinicHomeWorkspace; label: string }[] = [];
  const hasDentalSchedule = dental && (canViewAppointments || assistant.allowed);
  if (hasDentalSchedule) options.push({ value: "schedule", label: t("calendar.daySchedule") });
  if (reception.allowed) options.push({ value: "reception", label: t("medical.home.reception") });
  if (assistant.allowed) options.push({ value: "assistant", label: t("medical.home.assistant") });
  if (!dental) options.push({ value: "schedule", label: t("nav.dashboard") });
  const active = options.find(option => option.value === requested) || options[0];
  const scheduleNeedsAssistantAccess = dental && (!requested || requested === "schedule") && !canViewAppointments;
  const unavailable = requestedAccess ?? (scheduleNeedsAssistantAccess && assistant.error &&
    getSectionErrorScene(assistant.error) !== "403" ? assistant : null);
  const accessFailure = useSectionQueriesFailure(unavailable ? [unavailable] : []);
  if (requestedAccess?.isLoading || (scheduleNeedsAssistantAccess && assistant.isLoading) ||
      ((!dental || !canViewAppointments) && !requested && (reception.isLoading || assistant.isLoading))) return <LoadingState scope="page" />;
  if (accessFailure) return accessFailure;
  if (unavailable?.error) return <ErrorState error={unavailable.error}
    onReadRetry={() => unavailable.refetch({ cancelRefetch: false })} retrying={unavailable.isFetching} />;
  if (requestedAccess && !requestedAccess.allowed) return <SectionForbidden />;
  if (requested === "schedule" && active?.value !== "schedule") return <SectionForbidden />;
  if (!business || !user || !active) return <EmptyState title={t("medical.home.noSections")} />;

  const branches = reception.data?.branches ?? [];
  const branch = params.get("branch");
  if (active.value === "reception" && branch !== null && !branches.some(item => String(item.id) === branch)) return <SectionForbidden />;

  function selectWorkspace(next: ClinicHomeWorkspace) {
    if (next !== active?.value) setParams(current => {
      const updated = new URLSearchParams(current);
      if (hasDentalSchedule && next === "schedule") updated.delete("workspace");
      else updated.set("workspace", next);
      updated.delete("invitation");
      updated.delete("request");
      updated.delete("branch");
      return updated;
    });
  }

  const tabs = hasDentalSchedule ? options.filter(option => option.value !== "reception") : options;
  const hasTabs = tabs.length > 1 && tabs.includes(active);
  const showDentalSchedule = dental && active.value === "schedule";
  return <div data-testid="clinic-home" className={cn("min-w-0 space-y-4",
    showDentalSchedule && "xl:flex xl:h-[calc(100dvh-var(--app-header-height)-1rem)] xl:min-h-[30rem] xl:flex-col")}>
    <h1 className="sr-only">{t("nav.dashboard")}</h1>
    {hasTabs && <Tabs value={active.value} options={tabs} onChange={selectWorkspace}
      appearance="underline" idPrefix="clinic-home" ariaLabel={t("nav.dashboard")} />}
    <section key={`${business.id}:${user.id}:${active.value}`} id={`clinic-home-panel-${active.value}`}
      className={showDentalSchedule ? "min-w-0 xl:flex xl:min-h-0 xl:flex-1 xl:flex-col" : undefined}
      role={hasTabs ? "tabpanel" : undefined} aria-labelledby={hasTabs ? `clinic-home-tab-${active.value}` : undefined}>
      <Suspense fallback={<LoadingState />}>
        {active.value === "schedule" ? (showDentalSchedule ? <DentalCalendarHome assistantAccess={assistant.allowed}
          onOpenReception={reception.allowed ? () => selectWorkspace("reception") : undefined} /> : schedule)
          : active.value === "assistant" ? <AssistantAppointments businessId={Number(business.id)} />
          : <ReceptionQueue businessId={Number(business.id)} timeZone={business.timezone} branches={branches} userId={String(user.id)}
            onBackToSchedule={hasDentalSchedule ? () => selectWorkspace("schedule") : undefined}
            canViewAppointments={canViewAppointments} canCreateAppointment={hasPermission(user, business.id, "appointments", "create")} />}
      </Suspense>
    </section>
  </div>;
}
