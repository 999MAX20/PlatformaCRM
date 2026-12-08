import { createContext, lazy, Suspense, useCallback, useContext, type ReactNode } from "react";
import { Navigate, useLocation } from "react-router";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { useAuth } from "../auth/AuthProvider";
import { TerminologyProvider } from "../../lib/i18n";
import { LoadingState } from "../../components/ui/StateViews";
import { patientRoute } from "./patientRoute";

const DentalTerminologyProvider = lazy(() => import("./DentalTerminologyProvider"));

const DentalWorkspaceContext = createContext(false);
const neutralTemplate = (_key: string, template: string) => template;

export function useDentalWorkspace() {
  return useContext(DentalWorkspaceContext);
}

export function usePatientRoute() {
  const dental = useDentalWorkspace();
  return useCallback((path: string) => patientRoute(path, dental), [dental]);
}

export function PatientWorkspaceScope({ children }: { children: ReactNode }) {
  const { business, isLoading } = useActiveBusiness();
  const { user } = useAuth();
  const location = useLocation();
  const capability = user?.capabilities?.[String(business?.id)];
  const dental = capability?.business_type === "dentistry";
  const path = patientRoute(location.pathname, dental);
  if (!isLoading && path !== location.pathname) {
    const target = dental ? path : path.replace(/^(\/app\/clients\/\d+)\/[^/]+\/?$/, "$1");
    return <Navigate replace to={`${target}${location.search}${location.hash}`} state={location.state} />;
  }
  return <DentalWorkspaceContext.Provider value={dental}>
    {dental ? (
      <Suspense fallback={<LoadingState />}>
        <DentalTerminologyProvider>{children}</DentalTerminologyProvider>
      </Suspense>
    ) : (
      <TerminologyProvider transform={neutralTemplate}>{children}</TerminologyProvider>
    )}
  </DentalWorkspaceContext.Provider>;
}
