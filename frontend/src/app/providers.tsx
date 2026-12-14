import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import axios from "axios";
import { useEffect, useRef, useState } from "react";

import { ActionConfirmProvider } from "../components/actions/ActionConfirmProvider";
import { Button } from "../components/ui/Button";
import { ConnectivityStatus } from "../components/ui/ConnectivityStatus";
import { LoadingIndicator } from "../components/ui/LoadingIndicator";
import { StatusNotice } from "../components/ui/StatusNotice";
import { UndoToastProvider } from "../components/actions/UndoToastProvider";
import { NotificationProvider } from "../components/notifications/NotificationProvider";
import { NotificationHost } from "../components/notifications/NotificationHost";
import { AuthProvider, useAuth } from "../features/auth/AuthProvider";
import { I18nProvider, prepareLanguage, translate, useI18n, type Language } from "../lib/i18n";

function SessionLanguage({ children }: { children: React.ReactNode }) {
  const { user, isAuthenticated } = useAuth();
  const { language, setLanguage, t } = useI18n();
  const saved = isAuthenticated ? user?.preferences?.language : undefined;
  const target = saved === "kk" || saved === "ru" || saved === "en" ? saved : undefined;
  // The session key resets this gate on login. A profile refresh must keep drafts mounted.
  const [started, setStarted] = useState(!target || target === language);
  const [failed, setFailed] = useState<Language | null>(null);

  useEffect(() => {
    if (!target || target === language) {
      setStarted(true);
      return;
    }
    if (failed === target) return;
    let active = true;
    void prepareLanguage(target).then(() => {
      if (active) setLanguage(target);
    }).catch(() => {
      if (active) setFailed(target);
    });
    return () => { active = false; };
  }, [target, language, setLanguage, failed]);

  if (started || !target) return children;
  if (failed === target) {
    return <main className="grid min-h-dvh place-items-center px-4 py-8">
      <StatusNotice tone="warning" title={t("errorBoundary.text")}
        action={<Button onClick={() => window.location.reload()}>{t("errorBoundary.reload")}</Button>} />
    </main>;
  }
  return <LoadingIndicator scope="page" label={translate(target, "common.loadingData")} />;
}

function SessionProviders({ children }: { children: React.ReactNode }) {
  const { isAuthenticated } = useAuth();
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 5 * 60_000,
            gcTime: 30 * 60_000,
            refetchOnWindowFocus: false,
            refetchOnReconnect: true,
            retry: (failureCount, error) => {
              if (axios.isCancel(error)) return false;
              if (axios.isAxiosError(error) && error.response?.status && error.response.status < 500) {
                return false;
              }
              return failureCount < 1;
            },
          },
        },
      }),
  );
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // StrictMode replays effects without discarding this client. Only clear
      // on an actual scope change/unmount, not that development-only replay.
      queueMicrotask(() => {
        if (mounted.current) return;
        void queryClient.cancelQueries();
        queryClient.clear();
      });
    };
  }, [queryClient]);

  return (
    <QueryClientProvider client={queryClient}>
        <ConnectivityStatus monitor={isAuthenticated} />
        <ActionConfirmProvider>
          <NotificationProvider>
            <UndoToastProvider>
              {children}
            </UndoToastProvider>
          </NotificationProvider>
        </ActionConfirmProvider>
    </QueryClientProvider>
  );
}

function AuthenticatedProviders({ children }: { children: React.ReactNode }) {
  const { user, sessionGeneration } = useAuth();
  // Scope generic query keys and pending action callbacks to identity/access.
  // Profile/preferences changes deliberately preserve the current workspace.
  const scope = JSON.stringify([
    sessionGeneration, user?.id, user?.role,
    user?.is_platform_user, user?.is_merchant_user,
    user?.businesses.map((business) => business.id),
    user?.memberships, user?.effective_permissions, user?.capabilities,
  ]);
  return <SessionLanguage key={scope}><SessionProviders>{children}</SessionProviders></SessionLanguage>;
}

export function AppProviders({ children }: { children: React.ReactNode }) {
  return (
    <I18nProvider>
      <NotificationHost>
      <AuthProvider>
        <AuthenticatedProviders>{children}</AuthenticatedProviders>
      </AuthProvider>
      </NotificationHost>
    </I18nProvider>
  );
}
