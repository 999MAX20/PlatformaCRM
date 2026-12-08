import { useEffect } from "react";
import { isRouteErrorResponse, useRouteError } from "react-router";

import { normalizeAppError, type AppError } from "../../api/appError";
import { useI18n } from "../../lib/i18n";
import { captureFrontendError } from "../../lib/monitoring";
import { Button } from "./Button";
import { PageFallbackLayout } from "./FallbackSurfaces";

function getRouteAppError(error: unknown): AppError {
  if (isRouteErrorResponse(error)) {
    const category = error.status === 403 ? "permission" : error.status === 404 ? "not_found" : "internal";
    const code = category === "permission" ? "permission_denied" : category === "not_found" ? "not_found" : "internal_error";
    const messageKey = category === "permission"
      ? "routeError.forbidden"
      : category === "not_found"
        ? "routeError.notFound"
        : "routeError.generic";

    return {
      category,
      code,
      fieldErrors: {},
      messageKey,
      retryable: false,
      retryPolicy: "never_blindly",
      source: "runtime",
      status: error.status,
    };
  }

  const normalized = normalizeAppError(error);
  return {
    ...normalized,
    fieldErrors: {},
    messageKey: normalized.source === "api" ? normalized.messageKey : "routeError.generic",
    retryable: false,
    retryAfterSeconds: undefined,
    retryPolicy: "never_blindly",
  };
}

type RouteErrorViewProps = {
  error: unknown;
  onBack: () => void;
  onHome: () => void;
  onRetry?: () => void;
};

export function RouteErrorView({ error, onBack, onHome, onRetry = () => window.location.reload() }: RouteErrorViewProps) {
  const { t } = useI18n();
  const appError = getRouteAppError(error);

  const scene = appError.category === "permission" ? "403" : appError.category === "not_found" ? "404" : "503";
  const title = scene === "403" ? "routeError.sectionForbidden" : scene === "404" ? "notFound.title" : "routeError.sectionFailed";
  return <PageFallbackLayout scene={scene} testId="route-error" title={t(title)} message={t(appError.messageKey)}
    actions={<>
      {scene === "503" ? <Button type="button" size="lg" onClick={onRetry}>{t("common.retry")}</Button> : null}
      <Button type="button" size="lg" variant="secondary" onClick={onBack}>{t("routeError.back")}</Button>
      <Button type="button" size="lg" variant={scene === "503" ? "secondary" : "primary"} onClick={onHome}>{t("routeError.home")}</Button>
    </>} />;
}

export function RouteErrorBoundary() {
  const error = useRouteError();

  useEffect(() => {
    captureFrontendError(error, { boundary: "route" });
  }, [error]);

  return <RouteErrorView error={error} onBack={() => window.history.back()}
    onHome={() => window.location.assign(window.location.pathname.startsWith("/platform") ? "/platform" : "/app")} />;
}
