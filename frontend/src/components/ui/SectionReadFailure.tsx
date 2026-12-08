import { normalizeAppError } from "../../api/appError";
import { useI18n } from "../../lib/i18n";
import { PageFallback } from "./FallbackSurfaces";
import { useSectionReadRetry } from "./useSectionReadRetry";

export function getSectionErrorScene(error: unknown) {
  const { category } = normalizeAppError(error);
  if (category === "permission") return "403";
  if (category === "temporary" || category === "internal") return "503";
  return undefined;
}

export function SectionReadFailure({ error, retry, retrying, message, homePath = "/app" }: {
  error: unknown;
  retry: () => Promise<unknown>;
  retrying?: boolean;
  message?: string;
  homePath?: string;
}) {
  const { t } = useI18n();
  const scene = getSectionErrorScene(error);
  if (!scene) return null;
  const appError = normalizeAppError(error);
  const denied = scene === "403";
  const description = denied
    ? t(appError.code === "module_disabled" ? appError.messageKey : "routeError.forbidden")
    : t("routeError.generic") + (message ? " " + message : "");
  return <PageFallback scene={scene}
    title={t(denied ? "routeError.sectionForbidden" : "routeError.sectionFailed")}
    message={description}
    error={denied ? appError : { ...appError, retryable: true }}
    onRetry={denied ? undefined : retry}
    retrying={retrying}
    secondaryAction={denied ? <a href={homePath} className="platforma-focus-ring inline-flex min-h-11 items-center rounded-control bg-brand-500 px-5 text-sm font-semibold text-white hover:bg-brand-600">{t("notFound.backWorkspace")}</a> : undefined}
  />;
}

type SectionQuery = {
  error: unknown;
  data: unknown;
  isFetching: boolean;
  isPlaceholderData?: boolean;
  refetch: (options: { cancelRefetch: boolean }) => Promise<unknown>;
};

export function useSectionQueryFailure(query: SectionQuery, homePath?: string) {
  return useSectionQueriesFailure([query], homePath);
}

export function useSectionQueriesFailure(queries: SectionQuery[], homePath?: string) {
  const { retry, retryError } = useSectionReadRetry();
  const failed = queries.filter(query => query.error && (
    !query.data || query.isPlaceholderData || getSectionErrorScene(query.error) === "403"
  ));
  const error = failed.find(query => getSectionErrorScene(query.error) === "403")?.error
    || failed.find(query => getSectionErrorScene(query.error))?.error
    || retryError;
  if (!error) return null;
  return <SectionReadFailure error={error} homePath={homePath}
    retrying={Boolean(retryError) || failed.some(query => query.isFetching)}
    retry={() => retry(error, () => Promise.all(failed.map(query => query.refetch({ cancelRefetch: false }))))} />;
}
