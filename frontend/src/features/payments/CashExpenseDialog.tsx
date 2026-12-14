import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { normalizeAppError } from "../../api/appError";
import type { CashShift } from "../../api/cashShifts";
import { financeExpenseDraftsApi, type CashExpenseInput } from "../../api/financeExpenseDrafts";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { formatMoney } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { usePaymentDraftGuard } from "./usePaymentDraftGuard";

export function CashExpenseDialog({ business, shift, onClose, onSaved }: {
  business: Id; shift: CashShift; onClose: () => void; onSaved: () => void;
}) {
  const { t, language } = useI18n();
  const cache = useQueryClient();
  const [draft, setDraft] = useState("");
  const [category, setCategory] = useState("");
  const [fields, setFields] = useState({ title: "", amount: "", evidence: "" });
  const attempt = useRef<{ key: string; revision: number; fields: CashExpenseInput }>(null);
  const submitting = useRef(false);
  const choices = useQuery({ queryKey: ["cash-expense-options", business, shift.id], retry: false, gcTime: 0,
    queryFn: ({ signal }) => financeExpenseDraftsApi.cashOptions(business, shift.id, signal) });
  const post = useMutation({
    mutationFn: ({ key, revision, fields }: NonNullable<typeof attempt.current>) =>
      financeExpenseDraftsApi.postCash(business, shift.id, revision, fields, key),
    onSettled: () => { submitting.current = false; },
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ["cashflow", business] });
      void cache.invalidateQueries({ queryKey: ["finance-expense-drafts", business] });
      void cache.invalidateQueries({ queryKey: ["finance-cash-status", business] });
      onSaved();
    },
  });
  const problem = post.error ? normalizeAppError(post.error) : null;
  const uncertain = Boolean(problem && (!problem.status || problem.status >= 500 || problem.code === "idempotency_conflict"));
  const stale = problem?.code === "invalid_transition";
  usePaymentDraftGuard(Boolean(draft || fields.title || fields.amount || fields.evidence), post.isPending, uncertain);
  const canSubmit = uncertain || (!stale && choices.data && (draft || category && fields.title.trim() && fields.amount && fields.evidence.trim()));
  const blank = { value: "", label: t("financeExpenses.choose") };
  const close = () => { if (!post.isPending && !uncertain) onClose(); };
  const formId = useId();
  return <Modal open title={t("financeExpenses.postCash")} onClose={close} closeOnBackdrop={false} testId="cash-expense-dialog" fitVisualViewport footer={
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" onClick={close} disabled={post.isPending || uncertain}>{t("common.cancel")}</Button>
        <Button type="submit" form={formId} disabled={!canSubmit} isLoading={post.isPending}>{t(uncertain ? "common.retry" : "financeExpenses.recordPaid")}</Button>
      </div>
  }>
    <form id={formId} className="space-y-3" onSubmit={event => {
      event.preventDefault();
      if (!canSubmit || submitting.current) return;
      const pending = uncertain ? attempt.current : { key: crypto.randomUUID(), revision: shift.revision,
        fields: draft ? { draft: Number(draft) } : { ...fields, amount: fields.amount.replace(",", "."), category: Number(category) } };
      if (pending) { submitting.current = true; attempt.current = pending; post.mutate(pending); }
    }}>
      <p className="text-sm">{shift.register.branch_name} · {shift.register.name} · #{shift.id}</p>
      {choices.isPending && <LoadingState />}
      {choices.error && <ErrorState error={choices.error} onReadRetry={() => choices.refetch()} />}
      <fieldset className="space-y-3" disabled={post.isPending || uncertain || stale}>
        {!!choices.data?.drafts.length && <Select label={t("financeExpenses.unpaidDraft")} value={draft}
          options={[{ value: "", label: t("financeExpenses.newCash") }, ...choices.data.drafts.map(row => ({
            value: row.id, label: `${row.title} · ${formatMoney(row.amount, shift.currency, language)}`,
          }))]} onChange={event => setDraft(event.target.value)} />}
        {!draft && choices.data && <>
          <Input required maxLength={160} label={t("financeExpenses.description")} value={fields.title}
            onChange={event => setFields({ ...fields, title: event.target.value })} />
          <Select label={t("financeExpenses.category")} required value={category}
            options={[blank, ...choices.data.categories.map(row => ({ value: row.id, label: row.name }))]}
            onChange={event => setCategory(event.target.value)} />
          <Input required inputMode="decimal" pattern="[0-9]{1,12}([.,][0-9]{1,2})?" label={t("financeExpenses.amount")}
            value={fields.amount} onChange={event => setFields({ ...fields, amount: event.target.value })} />
          <Input required maxLength={300} label={t("financeExpenses.evidence")} value={fields.evidence}
            onChange={event => setFields({ ...fields, evidence: event.target.value })} />
        </>}
      </fieldset>
      {post.error && <ErrorState error={post.error} message={uncertain ? t("payments.uncertain") : undefined} />}
    </form>
  </Modal>;
}
