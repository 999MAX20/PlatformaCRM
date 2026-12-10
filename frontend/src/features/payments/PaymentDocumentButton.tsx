import { useMutation } from "@tanstack/react-query";
import { saveReportFile } from "../../api/analyticsExports";
import { paymentsApi, type Payment } from "../../api/payments";
import { Button } from "../../components/ui/Button";
import { ErrorState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";

export function PaymentDocumentButton({ payment }: { payment: Payment }) {
  const { t, language } = useI18n();
  const download = useMutation({
    mutationFn: async () => saveReportFile(await paymentsApi.document(payment.business, payment.id, language),
      `payment-${payment.id}.pdf`),
    retry: false,
  });
  return <div className="min-w-0 space-y-2">
    <Button type="button" variant="secondary" isLoading={download.isPending} onClick={() => download.mutate()}>
      {t("payments.downloadDocument")}
    </Button>
    {download.error && <ErrorState error={download.error} />}
  </div>;
}
