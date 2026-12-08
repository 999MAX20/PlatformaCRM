import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type FormEvent } from "react";
import { normalizeAppError } from "../../api/appError";
import { visitPlansApi, type AllocatedRefundDraft, type VisitPlan } from "../../api/visitPlans";
import { useActionConfirm } from "../../components/actions/ActionConfirmProvider";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { Textarea } from "../../components/ui/Textarea";
import { formatMoney } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { paymentSubmissionId } from "../payments/paymentSubmissionId";
import { usePaymentDraftGuard } from "../payments/usePaymentDraftGuard";

type RefundSubmission = AllocatedRefundDraft & { preview_hash: string; reason: string; consent: true };

export function PlanAllocatedRefundDialog({ plan, onClose }: { plan: VisitPlan; onClose: () => void }) {
  const { t, language } = useI18n();
  const cache = useQueryClient();
  const confirm = useActionConfirm();
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(plan.revision);
  const [allocation, setAllocation] = useState("");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [consent, setConsent] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const attempt = useRef<{ key: string; payload: RefundSubmission } | undefined>(undefined);
  const submitting = useRef(false);
  const options = useQuery({
    queryKey: ["visit-plans", "allocated-refund-options", plan.business, plan.id, revision, page],
    queryFn: ({ signal }) => visitPlansApi.allocatedRefundOptions(plan.business, plan.id, page, signal),
  });
  const review = useMutation({
    mutationFn: (payload: AllocatedRefundDraft) => visitPlansApi.previewAllocatedRefund(plan.business, plan.id, payload),
  });
  const save = useMutation({
    mutationFn: ({ key, payload }: NonNullable<typeof attempt.current>) =>
      visitPlansApi.command(plan.business, plan.id, "refund-allocation", payload, key),
    onSuccess: async () => {
      await Promise.all([
        cache.invalidateQueries({ queryKey: ["visit-plans"] }),
        cache.invalidateQueries({ queryKey: ["client-payments"] }),
      ]);
      onClose();
    },
    onError: error => {
      const issue = normalizeAppError(error);
      const unknown = !issue.status || issue.status >= 500 || issue.code === "idempotency_conflict";
      setUncertain(unknown);
      if (!unknown) attempt.current = undefined;
    },
    onSettled: () => { submitting.current = false; },
  });
  const preview = review.data;
  const issue = save.error || review.error || options.error;
  const stale = !uncertain && (plan.revision !== revision || normalizeAppError(issue).status === 409);
  const pending = review.isPending || save.isPending;
  const dirty = Boolean(allocation || amount || reason);
  usePaymentDraftGuard(dirty, pending, uncertain);

  function resetPreview() {
    review.reset();
    save.reset();
    setConsent(false);
    attempt.current = undefined;
  }

  const refresh = useMutation({
    mutationFn: () => visitPlansApi.get(plan.business, plan.id),
    onSuccess: async current => {
      setRevision(current.revision);
      setAllocation("");
      setPage(1);
      resetPreview();
      await cache.invalidateQueries({ queryKey: ["visit-plans"] });
    },
  });

  async function close() {
    if (pending) return;
    if (dirty || uncertain) {
      const result = await confirm({ title: t("payments.discardTitle"),
        description: t(uncertain ? "payments.uncertainClose" : "payments.discardText"),
        confirmLabel: t("payments.discard"), tone: "warning" });
      if (!result.confirmed) return;
    }
    onClose();
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (pending || stale || submitting.current) return;
    const draft = { expected_revision: revision, allocation_id: Number(allocation), amount: amount.trim().replace(",", ".") };
    if (!uncertain && !preview) {
      review.mutate(draft);
      return;
    }
    if (!uncertain && preview && consent && reason.trim()) {
      attempt.current = { key: paymentSubmissionId(),
        payload: { ...draft, preview_hash: preview.preview_hash, reason: reason.trim(), consent: true } };
    }
    if (attempt.current) {
      submitting.current = true;
      save.mutate(attempt.current);
    }
  }

  const choices = options.data?.results ?? [];
  const cash = (value: string) => formatMoney(value, preview?.currency, language);
  return <Modal open title={t("planAllocatedRefund.dialogTitle")} size="lg" closeOnBackdrop={false} onClose={() => void close()}>
    <form onSubmit={submit} className="space-y-4">
      <p className="text-sm text-platforma-subtle">{t("planAllocatedRefund.manual")}</p>
      {issue && <ErrorState inFlow error={issue} />}
      {refresh.error && <ErrorState inFlow error={refresh.error} />}
      {uncertain && <p role="alert">{t("payments.uncertain")}</p>}
      {stale && <Button type="button" variant="secondary" onClick={() => refresh.mutate()}
        isLoading={refresh.isPending}>{t("planMoney.refresh")}</Button>}
      {options.isPending && <LoadingState />}
      {!options.isPending && !options.error && !choices.length && <p>{t("planAllocatedRefund.empty")}</p>}
      {options.error && !stale && !preview && <Button type="button" variant="secondary"
        onClick={() => void options.refetch()}>{t("common.retry")}</Button>}
      <fieldset disabled={pending || uncertain || stale || options.isPending || Boolean(options.error)} className="min-w-0 space-y-3">
        {choices.length > 0 && <>
          <Select label={t("planAllocatedRefund.source")} value={allocation} required
            options={[{ value: "", label: t("planMoney.selectSource") }, ...choices.map(choice => ({
              value: choice.id, label: t("planAllocatedRefund.option", {
                visit: choice.appointment, receipt: choice.receipt, amount: formatMoney(choice.amount, choice.currency, language),
              }),
            }))]} onChange={event => { setAllocation(event.target.value); resetPreview(); }} />
          {(options.data?.previous || options.data?.next) && <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" disabled={!options.data?.previous}
              onClick={() => { setPage(page - 1); setAllocation(""); resetPreview(); }}>{t("pagination.previous")}</Button>
            <Button type="button" variant="secondary" disabled={!options.data?.next}
              onClick={() => { setPage(page + 1); setAllocation(""); resetPreview(); }}>{t("pagination.next")}</Button>
          </div>}
          <Input label={t("payments.amount")} inputMode="decimal" required value={amount}
            onChange={event => { setAmount(event.target.value); resetPreview(); }} />
        </>}
        {preview && <>
          <dl className="grid gap-3 rounded-card bg-surface-muted p-3 sm:grid-cols-2" aria-live="polite">
            <div><dt>{t("planAllocatedRefund.debtBefore")}</dt><dd className="font-semibold tabular-nums">{cash(preview.debt_before)}</dd></div>
            <div><dt>{t("planAllocatedRefund.debtAfter")}</dt><dd className="font-semibold tabular-nums">{cash(preview.debt_after)}</dd></div>
          </dl>
          <Textarea label={t("plans.reason")} required maxLength={500} value={reason} onChange={event => setReason(event.target.value)} />
          <label className="flex min-h-11 items-center gap-3 text-sm">
            <input className="platforma-focus-ring" type="checkbox" required checked={consent}
              onChange={event => setConsent(event.target.checked)} />
            {t("planAllocatedRefund.consent")}
          </label>
        </>}
      </fieldset>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" disabled={pending} onClick={() => void close()}>{t("common.cancel")}</Button>
        <Button type="submit" variant={preview ? "warning" : "primary"} isLoading={pending}
          disabled={stale || !uncertain && (!allocation || !amount || Boolean(options.error))}>
          {t(uncertain ? "common.retry" : preview ? "planAllocatedRefund.confirm" : "planMoney.calculate")}
        </Button>
      </div>
    </form>
  </Modal>;
}
