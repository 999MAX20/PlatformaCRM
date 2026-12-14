import { useLayoutEffect, useRef } from "react";
import { formatMoney } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";

export function formatBookingMoney(value: string | number, currency: string | undefined, language: string) {
  const text = formatMoney(value, currency, language);
  return currency === "KZT" ? text.replace("KZT", "₸") : text;
}

export function BookingPaymentSummary({ currency, total, paid, remaining, overpaid, agreed = false }: {
  currency: string; total: string | number; paid: string | number | null;
  remaining: string | number | null; overpaid: string | number | null; agreed?: boolean;
}) {
  const { t, language } = useI18n();
  const amount = (value: string | number) => formatBookingMoney(value, currency, language);
  const credit = overpaid !== null && Number(overpaid) > 0;
  return <div className="bk-stats bk-visit-totals" role="group" aria-label={t("calendar.card.payment")}>
    <div><span>{t(agreed ? "visitCalculation.total" : "calendar.card.price")}</span><strong>{amount(total)}</strong></div>
    {paid !== null && <div><span>{t("calendar.card.paid")}</span><strong>{amount(paid)}</strong></div>}
    {credit ? <div>{t("visitCalculation.overpaid", { value: "" }).trim()}<strong>{amount(overpaid)}</strong></div>
      : remaining !== null && <div><span>{t(agreed ? "planMoney.remaining" : "booking.remaining")}</span><strong>{amount(remaining)}</strong></div>}
  </div>;
}

// Restore keyboard context only for an explicit retry whose button disappeared.
// A background refetch must not move the user's focus.
export function useBookingReadFocus<T extends HTMLElement>(ready: boolean) {
  const target = useRef<T>(null);
  const requested = useRef(false);
  useLayoutEffect(() => {
    if (!requested.current || !ready) return;
    requested.current = false;
    if (document.activeElement === document.body || !document.activeElement) target.current?.focus();
  }, [ready]);
  return { target, retry: <R,>(read: () => R) => {
    requested.current = true;
    return read();
  } };
}
