import type { LoyaltyPreview } from "../../api/loyaltyPrograms";
import { formatDate } from "../../lib/format";
import { useI18n } from "../../lib/i18n";

export function LoyaltyExpiryPreview({ expiry }: { expiry: LoyaltyPreview["expiry"] }) {
  const { t, language } = useI18n();
  let label = t("loyaltyExpiry.unknown");
  if (expiry?.mode === "never") label = t("loyaltyExpiry.never");
  if (expiry?.mode === "days") label = expiry.expires_on
    ? t("loyaltyExpiry.expiration", { date: formatDate(expiry.expires_on, "UTC", language) })
    : t("loyaltyExpiry.invalidDay");
  return <p className="text-sm text-platforma-subtle">{label}</p>;
}
