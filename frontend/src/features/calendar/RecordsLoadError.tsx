import { getSectionErrorScene, SectionReadFailure } from "../../components/ui/SectionReadFailure";
import { normalizeAppError } from "../../api/appError";
import { Button } from "../../components/ui/Button";
import { InlineFallback } from "../../components/ui/FallbackSurfaces";
import { useI18n } from "../../lib/i18n";

export function RecordsLoadError({ error, retry, retrying, section = false }: { error: unknown; retry: () => Promise<unknown>; retrying: boolean; section?: boolean }) {
  const { t } = useI18n();
  const appError = normalizeAppError(error);
  if (section && getSectionErrorScene(error)) {
    return <SectionReadFailure error={error} retry={retry} retrying={retrying} />;
  }
  const isReadFailure = ["validation", "not_found", "temporary", "internal"].includes(appError.category);
  const invalidFilters = appError.category === "validation" && appError.status === 400;
  return <InlineFallback error={appError}
    title={isReadFailure ? t("records.loadFailed") : undefined}
    message={isReadFailure ? t(invalidFilters ? "records.invalidFilters" : "records.loadFailedHint") : undefined}
    action={<Button isLoading={retrying} onClick={() => void retry()}>{t("common.retry")}</Button>} />;
}
