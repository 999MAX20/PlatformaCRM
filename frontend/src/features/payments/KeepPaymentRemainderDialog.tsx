import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { paymentsApi, type Payment } from "../../api/payments";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Dialog } from "../../components/ui/Overlay";
import { ErrorState } from "../../components/ui/StateViews";
import { formatMoney } from "../../lib/format";
import { useI18n } from "../../lib/i18n";

export function KeepPaymentRemainderDialog({ payment, onClose }: { payment: Payment; onClose: () => void }) {
  const { t, language } = useI18n();
  const cache = useQueryClient();
  const [basis, setBasis] = useState("");
  const attempt = useRef({ basis: "", key: "" });
  const mutation = useMutation({
    mutationFn: () => {
      const reference = basis.trim();
      if (reference !== attempt.current.basis) attempt.current = { basis: reference, key: crypto.randomUUID() };
      return paymentsApi.keepRemainder(payment.business, payment.id, reference, attempt.current.key);
    },
    onSuccess: async () => {
      await Promise.all([cache.invalidateQueries({ queryKey: ["client-payments"] }),
        cache.invalidateQueries({ queryKey: ["finance-balance"] })]);
      onClose();
    },
  });
  return <Dialog open title={t("paymentReview.keep")} onClose={mutation.isPending ? () => {} : onClose}>
    <form className="space-y-3" onSubmit={event => {
      event.preventDefault();
      if (basis.trim() && !mutation.isPending) mutation.mutate();
    }}>
      <p className="text-sm">{payment.client_name} · #{payment.id} · {formatMoney(payment.remainder_review?.balance, payment.currency, language)}</p>
      <Input label={t("standaloneAdvance.consent")} required maxLength={500} value={basis}
        disabled={mutation.isPending} onChange={event => setBasis(event.target.value)} />
      {mutation.error && <ErrorState inFlow error={mutation.error} />}
      <Button type="submit" disabled={!basis.trim()} isLoading={mutation.isPending}>{t("paymentReview.keep")}</Button>
    </form>
  </Dialog>;
}
