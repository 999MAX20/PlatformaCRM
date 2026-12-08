import { Inbox } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";

import { normalizeAppError, type AppError } from "../../api/appError";
import { SERVICE_AVAILABLE_EVENT } from "../../api/connectivity";
import { useConnectionNoticeState } from "../notifications/NotificationHost";
import { cn } from "../../lib/cn";
import { useI18n } from "../../lib/i18n";
import { InlineFallback, PermissionFallback } from "./FallbackSurfaces";
import { LoadingIndicator } from "./LoadingIndicator";
import { useLocalLoadingScope, usePageLoading } from "./PageLoadingBoundary";

export function LoadingState({ label, scope = "block", initial = false }: { label?: string; scope?: "block" | "page"; initial?: boolean }) {
  const { t } = useI18n();
  usePageLoading(initial || scope === "page");
  const localScope = useLocalLoadingScope(scope);
  const resolvedLabel = label || t("common.loadingData");
  return <LoadingIndicator label={resolvedLabel} scope={localScope} />;
}

export function ErrorState({ error, message, action, onReadRetry, retrying, title, testId, inFlow }: {
  error?: unknown; message?: string; action?: React.ReactNode; onReadRetry?: () => Promise<unknown> | void; retrying?: boolean;
  title?: string; testId?: string; inFlow?: boolean;
}) {
  const { t } = useI18n();
  const { unavailable } = useConnectionNoticeState();
  const appError = useMemo(() => {
    const normalized = normalizeAppError(error);
    if (error !== undefined || !message) return normalized;
    // Legacy callers pass getApiErrorMessage(error). Recover presentation only;
    // never infer permissions or a write retry policy from translated text.
    const categories = {
      offline: "actions.errorNetwork", authentication: "actions.errorUnauthenticated",
      permission: "actions.errorForbidden", not_found: "actions.errorUnavailable",
      validation: "actions.errorValidation", conflict: "actions.errorConflict",
      rate_limit: "actions.errorRateLimited", temporary: "actions.errorTemporary",
    } as const;
    const category = (Object.keys(categories) as (keyof typeof categories)[]).find(key => t(categories[key]) === message);
    return category ? { ...normalized, category, messageKey: categories[category] } : normalized;
  }, [error, message, t]);
  const retry = useRef(onReadRetry);
  retry.current = onReadRetry;
  useEffect(() => {
    if (appError.category !== "offline" || !onReadRetry) return;
    const recover = () => { void Promise.resolve().then(() => retry.current?.()).catch(() => undefined); };
    window.addEventListener(SERVICE_AVAILABLE_EVENT, recover);
    return () => window.removeEventListener(SERVICE_AVAILABLE_EVENT, recover);
  }, [appError.category, Boolean(onReadRetry)]);
  if (unavailable && appError.category === "offline") return null;
  return <InlineFallback error={appError} message={message} action={action} onRetry={onReadRetry} retrying={retrying} title={title} testId={testId} inFlow={inFlow} />;
}

export function ForbiddenState({
  error,
  title,
  message,
}: {
  error?: AppError;
  title?: string;
  message?: string;
}) {
  const { t } = useI18n();
  const permissionError: AppError = error || {
    category: "permission", code: "permission_denied", fieldErrors: {},
    messageKey: "actions.errorForbidden", retryable: false,
    retryPolicy: "never_blindly", source: "runtime",
  };
  return <PermissionFallback error={permissionError}
    testId={error ? "permission-fallback" : "forbidden-state"}
    title={title || t("permissions.hiddenTitle")} message={message}
    guidance={t("permissions.hiddenText")} />;
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="rounded-card border border-dashed border-platforma-border bg-surface-card p-6 text-center shadow-card">
      <div className="mx-auto mb-3 grid h-11 w-11 place-items-center rounded-control bg-surface-muted text-platforma-subtle">
        <Inbox aria-hidden="true" size={22} />
      </div>
      <p className="text-base font-semibold text-platforma-ink">{title}</p>
      {description ? <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-platforma-subtle">{description}</p> : null}
      {action ? <div className="mt-4 flex justify-center">{action}</div> : null}
    </div>
  );
}

export function SkeletonBlock({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cn("animate-pulse rounded-control bg-surface-muted", className)} />;
}

export function PageSkeleton() {
  return <LoadingState scope="page" />;
}

export { ConnectivityBanner } from "./ConnectivityBanner";
export { FieldErrorSummary } from "./FieldErrorSummary";
export { InlineFallback, PageFallback, PermissionFallback } from "./FallbackSurfaces";
export { RecoveryDetails } from "./RecoveryDetails";
