import { useState } from "react";
import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { formatMoney } from "../../lib/format";
import { useI18n } from "../../lib/i18n";

const steps = ["patient", "review", "complete"] as const;
const amount = 7500;

export function PaymentTraining({ onClose }: { onClose: () => void }) {
  const { t, language } = useI18n();
  const [index, setIndex] = useState(0);
  const step = steps[index];
  const review = step === "review";
  const complete = step === "complete";

  return <Modal open title={t("voice.learn.payment.title")} onClose={onClose} size="sm"
    testId="payment-training" footer={
      <div className="flex flex-wrap items-center justify-end gap-2">
        {index > 0 && <Button type="button" variant="secondary" className="min-h-11"
          onClick={() => setIndex(index - 1)}>{t("common.back")}</Button>}
        {!complete && <Button type="button" variant="ghost" className="min-h-11"
          onClick={onClose}>{t("voice.learn.payment.skip")}</Button>}
        <Button type="button" className="min-h-11" onClick={complete ? onClose : () => setIndex(index + 1)}>
          {t(complete ? "voice.learn.payment.finish" : review ? "voice.learn.payment.confirm" : "voice.learn.payment.next")}
        </Button>
      </div>
    }>
    <div className="space-y-4 text-sm text-platforma-text">
      <p>{t("voice.learn.payment.safety")}</p>
      <section data-testid={`payment-training-${step}`} aria-live="polite" aria-atomic="true"
        className="space-y-3 rounded-xl border border-platforma-control bg-surface-muted p-4">
        <div className="space-y-1">
          <p className="text-platforma-subtle">{t("voice.learn.payment.progress", { current: index + 1, total: steps.length })}</p>
          <h3 className="font-semibold">{t(`voice.learn.payment.step.${step}`)}</h3>
        </div>
        {complete ? <p>{t("voice.learn.payment.result")}</p> : <dl className="grid gap-3">
          <div>
            <dt className="text-platforma-subtle">{t("payments.client")}</dt>
            <dd className="break-words font-medium">{t("voice.learn.payment.patient")}</dd>
          </div>
          {review && <>
            <div>
              <dt className="text-platforma-subtle">{t("payments.amount")}</dt>
              <dd className="font-medium">{formatMoney(amount, "KZT", language)}</dd>
            </div>
            <div>
              <dt className="text-platforma-subtle">{t("payments.method")}</dt>
              <dd className="font-medium">{t("payments.method.cash")}</dd>
            </div>
          </>}
        </dl>}
      </section>
    </div>
  </Modal>;
}
