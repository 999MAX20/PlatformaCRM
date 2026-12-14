import { useSectionQueryFailure } from "../components/ui/SectionReadFailure";
import { isValidElement, lazy, Suspense, useEffect, useState } from "react";
import { Link, Navigate, useLocation } from "react-router";
import { PageFallback, PageFallbackLayout } from "../components/ui/FallbackSurfaces";
import { normalizeAppError } from "../api/appError";
import { PermissionGate } from "../components/auth/PermissionGate";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";

import { LoadingState } from "../components/ui/StateViews";
import { clearSessionExpiredReturnTo, getSessionExpiredReturnTo, isSafeInternalReturnPath } from "../api/client";
import { useAuth } from "../features/auth/AuthProvider";

import { getAuthReturnPathFromState } from "../features/auth/authReturnPath";

import { useActiveBusiness } from "../hooks/useBusiness";
import { useI18n } from "../lib/i18n";
import { canOpenFormy, canOpenSettings, hasPermission, permissionForbiddenMessage, stockSources } from "../lib/permissions";
import { canViewAccountingReport } from "../lib/financePilot";
import { getUserStartPath } from "../lib/startPage";
import { BusinessAccessRevoked } from "../features/auth/BusinessAccessRevoked";
import { PatientWorkspaceScope, useDentalWorkspace } from "../features/medical/PatientWorkspaceScope";
import { useTemplateAccess } from "../features/medical/templates/useTemplateAccess";
import { useCredentialAccess } from "../features/medical/credentials/useCredentialAccess";
import { clinicHomePath, type ClinicHomeWorkspace } from "../features/medical/clinicHomePath";

const ClinicHome = lazy(() => import("../features/medical/ClinicHome"));
export function MerchantRoute({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, isLoading, isMerchantUser, isPlatformUser, user } =
    useAuth();
  const location = useLocation();
  if (isLoading) return <LoadingState scope="page" />;
  if (!isAuthenticated) return <Navigate to="/login" replace state={{ from: location }} />;
  if (!isMerchantUser && isPlatformUser)
    return <Navigate to="/platform" replace />;
  if (isMerchantUser && user?.business_access_revoked && !user.businesses.length)
    return <BusinessAccessRevoked />;
  return isMerchantUser ? <PatientWorkspaceScope>{children}</PatientWorkspaceScope> : <Navigate to="/login" replace />;
}
export function PlatformRoute({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, isLoading, isPlatformUser } = useAuth();
  const location = useLocation();
  if (isLoading) return <LoadingState scope="page" />;
  if (!isAuthenticated) return <Navigate to="/login" replace state={{ from: location }} />;
  return isPlatformUser ? children : <Navigate to="/app/dashboard" replace />;
}
export function PublicRoute({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, isLoading, isPlatformUser } = useAuth();
  const location = useLocation();
  const [storedReturnTo] = useState(() => getSessionExpiredReturnTo());

  useEffect(() => {
    if (isAuthenticated) clearSessionExpiredReturnTo();
  }, [isAuthenticated]);

  if (isLoading) return <LoadingState scope="page" />;
  if (!isAuthenticated) return children;

  const stateReturnTo = getAuthReturnPathFromState(location.state);
  const intendedPath = stateReturnTo || storedReturnTo;
  const fallback = isPlatformUser ? "/platform" : "/app";

  if (!intendedPath) return <Navigate to={fallback} replace />;
  if (intendedPath === "/google/complete") return <Navigate to={intendedPath} replace />;
  if (intendedPath.startsWith("/invite/")) return <Navigate to={intendedPath} replace />;
  if (!isSafeInternalReturnPath(intendedPath)) return <Navigate to={fallback} replace />;
  if (isPlatformUser && !intendedPath.startsWith("/platform")) return <Navigate to={fallback} replace />;
  if (!isPlatformUser && !intendedPath.startsWith("/app")) return <Navigate to={fallback} replace />;

  return <Navigate to={intendedPath} replace />;
}
export function LayoutLoader({ children }: { children: React.ReactNode }) {
  return <Suspense fallback={<LoadingState scope="page" />}>{children}</Suspense>;
}

export function PageLoader({ children }: { children: React.ReactNode }) {
  return (
    <PageLoadingBoundary identity={isValidElement(children) ? children.type : undefined}>
      <Suspense fallback={<LoadingState scope="page" />}>
        {children}
      </Suspense>
    </PageLoadingBoundary>
  );
}
export function SectionForbidden({ message }: { message?: string }) {
  const { t } = useI18n();
  return <PageFallbackLayout scene="403" title={t("routeError.sectionForbidden")}
    message={message || t("routeError.forbidden")}
    actions={<Link to="/app" className="platforma-focus-ring inline-flex min-h-11 items-center rounded-control bg-brand-500 px-5 text-sm font-semibold text-white hover:bg-brand-600">{t("notFound.backWorkspace")}</Link>} />;
}

export function PermissionRoute({
  resource,
  action = "view",
  children,
}: {
  resource?: string;
  action?: string;
  children: React.ReactNode;
}) {
  const { user } = useAuth();
  const { t } = useI18n();
  const businessQuery = useActiveBusiness();
  const { business, isLoading } = businessQuery;
  const sectionFailure = useSectionQueryFailure(businessQuery);
  if (!resource) return children;
  if (sectionFailure && !business) return sectionFailure;
  if (isLoading) return <LoadingState scope="page" />;
  if (!user || !business?.id)
    return (
      <SectionForbidden
        message={permissionForbiddenMessage(resource, action, t)}
      />
    );
  return (
    <PermissionGate resource={resource} action={action} mode="forbidden" fallback={<SectionForbidden message={permissionForbiddenMessage(resource, action, t)} />}>
      {children}
    </PermissionGate>
  );
}
export function CashShiftsAccessRoute({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const { business } = useActiveBusiness();
  const resource = canViewAccountingReport(user, business) ? "cash_accounting_reports" : "payments";
  return <PermissionRoute resource={resource}>{children}</PermissionRoute>;
}

export function AIAgentsAccessRoute({ children }: { children: React.ReactNode }) {
  const dental = useDentalWorkspace();
  return dental ? <PermissionRoute resource="ai_automation">{children}</PermissionRoute> : <>{children}</>;
}

export function FormyAccessRoute({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const businessQuery = useActiveBusiness();
  const failure = useSectionQueryFailure(businessQuery);
  if (failure && !businessQuery.business) return failure;
  if (businessQuery.isLoading) return <LoadingState scope="page" />;
  return canOpenFormy(user, businessQuery.business) ? children : <SectionForbidden />;
}

export function BusinessSettingsAccessRoute({ resource = "settings", children }: { resource?: string; children: React.ReactNode }) {
  const dental = useDentalWorkspace();
  return <PermissionRoute resource={resource} action={dental ? "update" : "view"}>{children}</PermissionRoute>;
}

export function UserStartRedirect() {
  const { user } = useAuth();
  const { business, isLoading } = useActiveBusiness();
  if (isLoading) return <LoadingState scope="page" />;
  const clinic = business?.business_type === "dentistry" || user?.capabilities?.[String(business?.id)]?.modules.medical_records;
  return <Navigate to={clinic ? "/app/dashboard" : getUserStartPath(user, business?.id)} replace />;
}

export function BusinessHomeRoute({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const { search } = useLocation();
  const businessQuery = useActiveBusiness();
  const error = useSectionQueryFailure(businessQuery);
  if (error && !businessQuery.business) return error;
  if (businessQuery.isLoading) return <LoadingState scope="page" />;
  const dental = businessQuery.business?.business_type === "dentistry";
  const medical = user?.capabilities?.[String(businessQuery.business?.id)]?.modules.medical_records;
  const workspace = new URLSearchParams(search).get("workspace");
  if (dental && !workspace && canViewAccountingReport(user, businessQuery.business)) {
    return <Navigate to="/app/finance/shifts" replace />;
  }
  if (dental || medical || workspace === "assistant" || workspace === "reception") {
    return <PageLoader><ClinicHome dental={dental} schedule={children} /></PageLoader>;
  }
  return children;
}

export function LegacyClinicHomeRedirect({ workspace }: { workspace: ClinicHomeWorkspace }) {
  const { search, hash, state } = useLocation();
  return <Navigate to={`${clinicHomePath(workspace, search)}${hash}`} state={state} replace />;
}

export function StockAccessRoute({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const businessQuery = useActiveBusiness();
  const error = useSectionQueryFailure(businessQuery);
  if (error && !businessQuery.business) return error;
  if (businessQuery.isLoading) return <LoadingState scope="page" />;
  const { internal, external } = stockSources(user, businessQuery.business?.id);
  return internal || external ? children : <SectionForbidden />;
}
export function SettingsAccessRoute({ children }: { children: React.ReactNode }) {
  const { hash } = useLocation();
  const dental = useDentalWorkspace();
  const { user } = useAuth();
  const { business, isLoading } = useActiveBusiness();
  const templates = useTemplateAccess();
  const credentials = useCredentialAccess();
  const { t } = useI18n();
  if (hash === "#appointment-messages") return <Navigate to="/app/outreach?tab=automation" replace />;
  if (isLoading) return <LoadingState scope="page" />;
  if (dental && hash === "#business-profile" && !hasPermission(user, business?.id, "settings", "update")) return <SectionForbidden />;
  if (canOpenSettings(user, business?.id, templates.allowed || credentials.allowed)) return children;
  if (templates.checking || credentials.checking) return <LoadingState scope="page" />;
  if (credentials.error && normalizeAppError(credentials.error).category !== "permission") return <PageFallback scene="503" title={t("routeError.sectionFailed")} error={normalizeAppError(credentials.error)} onRetry={() => credentials.refetch({ cancelRefetch: false })} retrying={credentials.isFetching} />;
  if (templates.error && normalizeAppError(templates.error).category !== "permission") return <PageFallback scene="503" title={t("routeError.sectionFailed")} error={normalizeAppError(templates.error)} onRetry={() => templates.refetch({ cancelRefetch: false })} retrying={templates.isFetching} />;
  return <SectionForbidden />;
}

export function IntegrationsSettingsRedirect() {
  const location = useLocation();
  return <Navigate to={`/app/settings${location.search}#integrations`} replace />;
}
export function LegacyDashboardRedirect() {
  const location = useLocation();
  const legacySuffix = location.pathname.replace(/^\/dashboard(?=\/|$)/, "");
  const targetPath = !legacySuffix || legacySuffix === "/"
    ? "/app/dashboard"
    : `/app${legacySuffix}`;
  return (
    <Navigate to={`${targetPath}${location.search}${location.hash}`} replace />
  );
}
export function BusinessRouteRedirect({ section }: { section: "services" | "resources" | "working-hours" }) {
  const location = useLocation();
  const { user } = useAuth();
  const { business, isLoading } = useActiveBusiness();
  if (isLoading) return <LoadingState scope="page" />;
  const action = business?.business_type === "dentistry" ? "update" : "view";
  let target = section === "services" && !hasPermission(user, business?.id, "clinic_services", action)
    && hasPermission(user, business?.id, "clinic_schedule", action) ? "working-hours" : section;
  if (action === "update" && target === "services" && !hasPermission(user, business?.id, "clinic_services", action)
      && hasPermission(user, business?.id, "settings", action)) target = "resources";
  const { internal, external } = stockSources(user, business?.id);
  const stockOnly = location.pathname === "/app/business" && target === "services"
    && !hasPermission(user, business?.id, "clinic_services", action) && (internal || external);
  return (
    <Navigate
      to={`/app/business/${stockOnly ? "stock" : target}${location.search}${location.hash}`}
      replace
    />
  );
}
