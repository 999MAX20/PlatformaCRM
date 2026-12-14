import { Link, useLocation } from "react-router";
import type { Payment } from "../../api/payments";
import { useI18n } from "../../lib/i18n";

export function PaymentDocumentButton({ payment }: { payment: Payment }) {
  const { t } = useI18n();
  const location = useLocation();
  return <Link className="platforma-focus-ring inline-flex min-h-11 items-center rounded-control border border-platforma-border px-3 text-sm font-medium"
    to={`/app/documents/payment/${payment.id}`}
    state={{ documentReturnTo: location.pathname + location.search, documentOriginState: location.state }}>
    {t("medical.registry.openVersion")}
  </Link>;
}
