import axios from "axios";
import { RefreshCw } from "lucide-react";

import { normalizeAppError } from "../../api/appError";
import { useI18n } from "../../lib/i18n";
import { Button } from "../ui/Button";
import { ErrorState } from "../ui/StateViews";

// A failed GET for a patient may return a bare 5xx from the gateway. Offer an
// explicit refresh only for that read. Keep backend denials and cooldowns intact.
export function BookingReadFailure({ error, busy, retry, accessOnly }: {
  error: unknown; busy: boolean; retry: () => void; accessOnly?: boolean;
}) {
  const { t } = useI18n();
  const failure = normalizeAppError(error);
  const temporary = failure.category === "temporary";
  const refresh = temporary && !failure.retryable && (failure.status ?? 0) >= 500 &&
    axios.isAxiosError(error) && error.response?.data?.retryable === undefined;
  const profile = !accessOnly && (temporary || failure.category === "internal");
  return <ErrorState inFlow error={error} title={profile ? t("medical.booking.surface.profileFailed") : undefined}
    onReadRetry={retry} retrying={busy}
    action={refresh ? <Button type="button" variant="secondary" disabled={busy} isLoading={busy} onClick={retry}>
      <RefreshCw size={16} aria-hidden />{t("common.retry")}
    </Button> : undefined} />;
}
