import { lazy, StrictMode, Suspense, useState } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, Outlet, RouterProvider } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { normalizeAppError } from "../../src/api/appError";
import { getApiErrorMessage } from "../../src/api/client";
import { NotificationHost } from "../../src/components/notifications/NotificationHost";
import { NotificationProvider } from "../../src/components/notifications/NotificationProvider";
import { ConnectivityStatus } from "../../src/components/ui/ConnectivityStatus";
import { ErrorState, ForbiddenState } from "../../src/components/ui/StateViews";
import { AppErrorBoundary } from "../../src/components/ui/AppErrorBoundary";
import { RouteErrorBoundary } from "../../src/components/ui/RouteErrorBoundary";
import { Button } from "../../src/components/ui/Button";
import { ActionConfirmProvider } from "../../src/components/actions/ActionConfirmProvider";
import { Dialog } from "../../src/components/ui/Overlay";
import { HeadDocumentsWorkspace } from "../../src/features/medical/documents/DocumentWorkspace";
import { I18nProvider, useI18n } from "../../src/lib/i18n";
import "@fontsource-variable/manrope";
import "../../src/styles.css";

const offline = { isAxiosError: true };
const serverError = { isAxiosError: true, response: { status: 503, data: { code: "temporary_service_failure", retryable: true } } };
const noOp = () => undefined;
const BrokenModule = lazy(async () => {
  if (sessionStorage.getItem("module-recovered")) return { default: () => <p data-testid="recovered">Recovered page</p> };
  throw new Error("Synthetic failed module import");
});
function Shell() {
  return <><header className="p-4" data-testid="shell">PlatformaCRM verification</header><main className="p-4"><Outlet /></main></>;
}
function Fixture() {
  const { t } = useI18n();
  const [failure, setFailure] = useState<unknown>();
  const [legacy, setLegacy] = useState(false);
  const [denied, setDenied] = useState(false);
  const [modal, setModal] = useState(false);
  const [documents, setDocuments] = useState(false);
  const [crash, setCrash] = useState(false);
  const [reads, setReads] = useState(0);
  const retry = () => { setReads(value => value + 1); setFailure(undefined); setLegacy(false); };
  const error = failure ? <ErrorState error={legacy ? undefined : failure} message={legacy ? getApiErrorMessage(failure) : undefined}
    onReadRetry={retry} action={<Button onClick={retry}>{t("common.retry")}</Button>} /> : null;
  if (crash) return <Suspense fallback={<p>Loading module</p>}><BrokenModule /></Suspense>;
  return <>
    <ConnectivityStatus monitor />
    <input data-testid="draft" aria-label="Draft" defaultValue="Preserved input" />
    <div className="flex flex-wrap gap-2 py-4">
      <Button data-testid="network" onClick={() => setFailure(offline)}>Network failure</Button>
      <Button data-testid="legacy" onClick={() => { setLegacy(true); setFailure(offline); }}>Legacy failure</Button>
      <Button data-testid="server" onClick={() => setFailure(serverError)}>Server failure</Button>
      <Button data-testid="denied" onClick={() => { setFailure(undefined); setDenied(true); }}>Denied</Button>
      <Button data-testid="documents" onClick={() => setDocuments(true)}>Documents</Button>
      <Button data-testid="dialog" onClick={() => setModal(true)}>Dialog</Button>
      <Button data-testid="crash" onClick={() => setCrash(true)}>Crash</Button>
    </div>
    <output data-testid="reads">{reads}</output>
    <p data-testid="anchor">Stable content position</p>
    {denied ? <ForbiddenState error={normalizeAppError({ isAxiosError: true, response: { status: 403, data: {} } })} /> : null}
    {!modal ? error : null}
    {documents ? <HeadDocumentsWorkspace businessId={1} patientId={1} branchId={1} onDenied={noOp} /> : null}
    <Dialog open={modal} onClose={() => setModal(false)} title="Recovery dialog">
      <input aria-label="Dialog draft" defaultValue="Dialog input" />
      {modal ? error : null}
    </Dialog>
  </>;
}
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const router = createBrowserRouter([{ element: <Shell />, children: [{ path: "*", element: <Fixture />, errorElement: <RouteErrorBoundary /> }] }]);
function RootCrash() {
  const [failed, setFailed] = useState(false);
  if (failed) throw new Error("Synthetic root failure, no providers available");
  return <button data-testid="root-crash" onClick={() => setFailed(true)}>Crash root</button>;
}
createRoot(document.getElementById("root")!).render(<StrictMode><AppErrorBoundary>{new URLSearchParams(location.search).has("root") ? <RootCrash /> : <I18nProvider><ActionConfirmProvider><NotificationHost><QueryClientProvider client={queryClient}><NotificationProvider><RouterProvider router={router} /></NotificationProvider></QueryClientProvider></NotificationHost></ActionConfirmProvider></I18nProvider>}</AppErrorBoundary></StrictMode>);
