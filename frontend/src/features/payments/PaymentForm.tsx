import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { paymentsApi, type MixedReceiptDraft, type Payment, type PaymentDraft, type PaymentMethod, type PaymentOption, type ReceivedPaymentDraft } from "../../api/payments";
import { getApiErrorMessage } from "../../api/client";
import { normalizeAppError } from "../../api/appError";
import { visitPlansApi } from "../../api/visitPlans";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Select } from "../../components/ui/Select";
import { Textarea } from "../../components/ui/Textarea";
import { Modal } from "../../components/ui/Modal";
import { ErrorState } from "../../components/ui/StateViews";
import { useActionConfirm } from "../../components/actions/ActionConfirmProvider";
import { formatMoney } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { PaymentEntityPicker } from "./PaymentEntityPicker";
import { paymentSubmissionId } from "./paymentSubmissionId";
import { usePaymentDraftGuard } from "./usePaymentDraftGuard";

function localNow() {
  const date = new Date();
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function validAmount(value: string) {
  return /^\d{1,12}(?:[.,]\d{1,2})?$/.test(value) && Number(value.replace(",", ".")) > 0;
}

const paymentMethods = ["cash", "card", "transfer", "other"] as const;


export type PaymentPreparation = { amount: string; method: PaymentMethod; note: string; token?: string };

export function PaymentForm({ businessId, currency, initialClient, initialAmount, preparation, fixedAppointment, original, plan, canLinkDeal, canLinkAppointment, allowMixedReceipt = false, inline = false, debtRepayment, visitBalance, advance, onClose, onSaved }: {
  businessId: number; currency: string; initialClient?: PaymentOption; original?: Payment;
  initialAmount?: string;
  preparation?: PaymentPreparation;
  fixedAppointment?: PaymentOption;
  plan?: { id: number; revision: number; total: string; remaining: string; appointments: PaymentOption[] };
  debtRepayment?: { remaining: string; onRefresh: () => void };
  visitBalance?: string | null;
  advance?: { branches: PaymentOption[] };
  canLinkDeal: boolean; canLinkAppointment: boolean; allowMixedReceipt?: boolean; inline?: boolean; onClose: () => void; onSaved: () => void;
}) {
  const { t, language } = useI18n();
  const confirm = useActionConfirm();
  const cache = useQueryClient();
  const [client, setClient] = useState<PaymentOption | null>(initialClient || null);
  const [advanceBranch, setAdvanceBranch] = useState(() => advance?.branches.length === 1 ? String(advance.branches[0].id) : "");
  const [linkKind, setLinkKind] = useState("");
  const [link, setLink] = useState<PaymentOption | null>(null);
  const [amount, setAmount] = useState(preparation?.amount || initialAmount || "");
  const [date, setDate] = useState(localNow);
  const [method, setMethod] = useState<PaymentMethod>(original?.method || preparation?.method || "cash");
  const [extraPayments, setExtraPayments] = useState<{ key: string; amount: string; method: PaymentMethod }[]>([]);
  const [note, setNote] = useState(preparation?.note || "");
  const [reason, setReason] = useState("");
  const [alreadyReceived, setAlreadyReceived] = useState(false);
  const [references, setReferences] = useState<Record<string, string>>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [uncertain, setUncertain] = useState(false);
  const [revision, setRevision] = useState(plan?.revision);
  const [stale, setStale] = useState(false);
  const attempt = useRef<PaymentDraft | MixedReceiptDraft | ReceivedPaymentDraft | null>(null);
  const submitting = useRef(false);
  const [dirty, setDirty] = useState(false);
  const mutation = useMutation({
    mutationFn: async (draft: PaymentDraft | MixedReceiptDraft | ReceivedPaymentDraft) => {
      if ("confirmed_received" in draft) await paymentsApi.recordReceived(draft);
      else if ("payments" in draft) await paymentsApi.mixedReceipt(draft);
      else await paymentsApi.create(draft);
    },
    onSettled: () => { submitting.current = false; },
    onSuccess: async () => {
      await Promise.all([cache.invalidateQueries({ queryKey: ["client-payments"] }), cache.invalidateQueries({ queryKey: ["crm-card"] }), cache.invalidateQueries({ queryKey: ["visit-plans"] }),
        cache.invalidateQueries({ queryKey: ["cashflow", businessId] }),
        cache.invalidateQueries({ queryKey: ["finance-cash-status", businessId] }),
        ...(advance || original?.advance_branch || alreadyReceived ? [cache.invalidateQueries({ queryKey: ["finance-balance"] })] : [])]);
      onSaved();
    },
    onError: (error) => {
      const status = (error as { response?: { status?: number } }).response?.status;
      // Transport/server failures may have committed: freeze this exact command
      // and retry with its existing identity. Validation errors are editable.
      const outdated = Boolean(plan || debtRepayment) && normalizeAppError(error).code === "invalid_transition";
      const preparationChanged = normalizeAppError(error).code === "booking_preparation_changed";
      setStale(outdated);
      setUncertain(!status || status >= 500 || status === 409 && !outdated && !preparationChanged);
      if (status && status < 500 && (status !== 409 || outdated)) attempt.current = null;
      if (status === 400) {
        const fields = normalizeAppError(error).fieldErrors;
        const names: Record<string, string> = { occurred_at: "date", deal: "link", appointment: "link" };
        setFieldErrors({ form: t("payments.checkFields"), ...Object.fromEntries(Object.keys(fields).map((key) => [names[key] || key, t("payments.checkFields")])) });
      }
    },
  });
  const paymentOptions = paymentMethods.map(value => ({
    value, label: t((inline || debtRepayment || advance) && value === "transfer" ? "financePilot.transfer" : `payments.method.${value}`),
  }));
  const mixed = allowMixedReceipt && currency === "KZT" && (fixedAppointment || plan) && !original && !preparation;
  const rows = [{ key: "first", amount, method }, ...extraPayments];
  const canRecordReceived = Boolean(inline && fixedAppointment && !original && !preparation && !plan &&
    visitBalance != null && currency === "KZT");
  const recordReceived = canRecordReceived && alreadyReceived;
  const mixedTotal = mixed && extraPayments.length && rows.every(row => validAmount(row.amount))
    ? rows.reduce((total, row) => total + Math.round(Number(row.amount.replace(",", ".")) * 100), 0) / 100 : null;
  const obsoletePreparation = normalizeAppError(mutation.error).code === "booking_preparation_changed";
  const debtBefore = debtRepayment ? Math.round(Number(debtRepayment.remaining) * 100) : null;
  const enteredCents = validAmount(amount) ? Math.round(Number(amount.replace(",", ".")) * 100) : null;
  const debtAfter = debtBefore !== null && enteredCents !== null && enteredCents <= debtBefore ? debtBefore - enteredCents : null;
  async function close() {
    if (mutation.isPending) return;
    if (dirty || uncertain) {
      const result = await confirm({ title: t("payments.discardTitle"), description: t(uncertain ? "payments.uncertainClose" : "payments.discardText"), confirmLabel: t("payments.discard"), tone: "warning" });
      if (!result.confirmed) return;
    }
    onClose();
  }
  usePaymentDraftGuard(dirty, mutation.isPending, uncertain);
  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (submitting.current || stale || obsoletePreparation) return;
    if (uncertain && attempt.current) { submitting.current = true; mutation.mutate(attempt.current); return; }
    const errors: Record<string, string> = {};
    if (!original && !client) errors.client = t("payments.required");
    if (advance && !advance.branches.some(branch => String(branch.id) === advanceBranch)) errors.advance_branch = t("payments.required");
    if (linkKind && !link) errors.link = t("payments.required");
    if (!validAmount(amount)) errors.amount = t("payments.amountInvalid");
    if (debtBefore !== null && enteredCents !== null && enteredCents > debtBefore) errors.amount = t("financePilot.debtLimit");
    if (mixed) for (const row of extraPayments) {
      if (!validAmount(row.amount)) errors[row.key] = t("payments.amountInvalid");
    }
    if (!recordReceived && visitBalance != null && (mixedTotal ?? (enteredCents === null ? 0 : enteredCents / 100)) > Number(visitBalance)) {
      errors.form = t("financePilot.debtLimit");
    }
    if (original && Number(amount.replace(",", ".")) > Number(original.remaining_amount)) errors.amount = t("payments.refundLimit", { amount: original.remaining_amount, currency: original.currency });
    if (!date || !Number.isFinite(new Date(date).getTime()) || new Date(date).getTime() > Date.now()) errors.date = t("payments.dateInvalid");
    if (original && new Date(date).getTime() < new Date(original.occurred_at).getTime()) errors.date = t("payments.refundDateInvalid");
    if (original && !reason.trim()) errors.reason = t("payments.required");
    if (recordReceived && rows.some(row => !references[row.key]?.trim())) errors.form = t("paymentReview.referencesRequired");
    setFieldErrors(errors);
    if (Object.keys(errors).length) return;
    const payload: PaymentDraft = {
      business: businessId, submission_id: paymentSubmissionId(), amount: amount.replace(",", "."),
      occurred_at: new Date(date).toISOString(), method, note,
      ...(preparation?.token ? { preparation_token: preparation.token } : {}),
      ...(debtRepayment ? { expected_visit_debt: debtRepayment.remaining } : {}),
      ...(advance ? { advance_branch: Number(advanceBranch) } : {}),
      ...(original ? { original: original.id, reason } : { client: client!.id, currency,
        ...(plan ? { plan: plan.id, expected_revision: revision } : {}),
        ...(linkKind === "deal" && link ? { deal: link.id } : {}),
        ...(fixedAppointment ? { appointment: fixedAppointment.id } : linkKind === "appointment" && link ? { appointment: link.id } : {}) }),
    };
    const draft: PaymentDraft | MixedReceiptDraft | ReceivedPaymentDraft = recordReceived && fixedAppointment ? {
      business: businessId, appointment: fixedAppointment.id, occurred_at: payload.occurred_at,
      submission_id: payload.submission_id, confirmed_received: true,
      payments: rows.map(row => ({ amount: row.amount.replace(",", "."), method: row.method, reference: references[row.key].trim() })),
    } : mixed && extraPayments.length ? {
      business: businessId, client: client!.id, appointment: payload.appointment,
      plan: payload.plan, expected_revision: payload.expected_revision,
      currency, submission_id: payload.submission_id, occurred_at: payload.occurred_at, note,
      payments: rows.map(row => ({ amount: row.amount.replace(",", "."), method: row.method })),
    } : payload;
    attempt.current = draft;
    submitting.current = true;
    mutation.mutate(draft);
  }
  const title = t(advance ? "financePilot.acceptAdvance" : debtRepayment ? "financePilot.payDebt" : original ? "payments.refund" : "payments.add");
  const methodSelect = <Select label={t("payments.method")} value={method}
    onChange={event => { setMethod(event.target.value as PaymentMethod); setDirty(true); }} options={paymentOptions} />;
  const showReference = (inline || debtRepayment || advance) && rows.some(row => row.method === "transfer");
  const form = <form onSubmit={submit} className="space-y-4" onChange={() => setDirty(true)} onKeyDown={(event) => {
      if (event.key === "Escape" && event.target instanceof Element && event.target.closest('[role="listbox"], [role="combobox"][aria-expanded="true"]')) event.stopPropagation();
    }}>
      {mutation.error && !(debtRepayment && stale) && <ErrorState error={mutation.error} message={obsoletePreparation ? t("medical.booking.saved.preparationChanged") : getApiErrorMessage(mutation.error)} />}
      {fieldErrors.form && <p role="alert" className="text-platforma-danger">{fieldErrors.form}</p>}
      {uncertain && <p role="alert">{t("payments.uncertain")}</p>}
      {plan && <p className="text-sm tabular-nums">{t("planMoney.total")}: {plan.total} {currency} · {t("planMoney.remaining")}: {plan.remaining} {currency}</p>}
      {debtRepayment && stale && <>
        <p role="alert">{t("financePilot.debtChanged")}</p>
        <Button type="button" variant="secondary" onClick={debtRepayment.onRefresh}>{t("financePilot.debtRefresh")}</Button>
      </>}
      {plan && stale && <><p role="alert">{t("planMoney.stale")}</p><Button type="button" variant="secondary" onClick={async () => {
        try {
          const current = await visitPlansApi.get(businessId, plan!.id);
          await cache.invalidateQueries({ queryKey: ["visit-plans"] });
          if (!current.money?.terms_current) return;
          setRevision(current.revision); setStale(false); mutation.reset();
        } catch { setFieldErrors({ form: t("planMoney.refreshFailed") }); }
      }}>{t("planMoney.refresh")}</Button></>}
      <fieldset disabled={mutation.isPending || uncertain || stale} className="space-y-4">
        {original ? <p>{original.client_name} · #{original.id} · {t("payments.refundLimit", { amount: original.remaining_amount, currency: original.currency })}</p>
          : initialClient ? <Input label={t("payments.client")} readOnly value={initialClient.label} />
          : <PaymentEntityPicker businessId={businessId} kind="client" value={client} error={fieldErrors.client} showSelectedId={Boolean(advance)}
            onChange={(value) => { setClient(value); setLink(null); setDirty(true); }} />}
        {advance && <Select label={t("branches.branch")} value={advanceBranch} error={fieldErrors.advance_branch}
          options={[{ value: "", label: t("common.select") }, ...advance.branches.map(branch => ({ value: branch.id, label: branch.label }))]}
          onChange={event => setAdvanceBranch(event.target.value)} />}
        {fixedAppointment && !inline && <Input label={t("payments.appointment")} value={fixedAppointment.label} readOnly error={fieldErrors.link} />}
        {!original && !fixedAppointment && !advance && <>
          <Select label={t(plan ? "planMoney.paymentTarget" : "payments.link")} value={linkKind} onChange={(e) => { setLinkKind(e.target.value); setLink(null); setDirty(true); }} options={[
            { value: "", label: plan ? `${t("plans.plan")} #${plan.id}` : t("payments.standalone") },
            ...(canLinkDeal ? [{ value: "deal", label: t("payments.deal") }] : []),
            ...(canLinkAppointment ? [{ value: "appointment", label: t("payments.appointment") }] : []),
          ]} />
          {plan && linkKind === "appointment" ? <Select label={t("payments.appointment")} value={link?.id || ""} options={[{ value: "", label: t("planMoney.selectVisit") }, ...plan.appointments.map(item => ({ value: item.id, label: item.label }))]} onChange={event => setLink(plan.appointments.find(item => item.id === Number(event.target.value)) || null)} />
            : client && (linkKind === "deal" || linkKind === "appointment") && <PaymentEntityPicker key={`${client.id}-${linkKind}`} businessId={businessId} kind={linkKind} clientId={client.id} value={link} error={fieldErrors.link} onChange={(value) => { setLink(value); setDirty(true); }} />}
        </>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Input label={`${t("payments.amount")} (${original?.currency || currency})`} value={amount} inputMode="decimal" maxLength={16} error={fieldErrors.amount} onChange={(e) => setAmount(e.target.value)} required />
          <Input label={`${t("payments.date")} (${Intl.DateTimeFormat().resolvedOptions().timeZone})`} type="datetime-local" value={date} max={localNow()} error={fieldErrors.date} onChange={(e) => setDate(e.target.value)} required />
          {(inline || debtRepayment || advance) && methodSelect}
          {showReference && <Input label={t("financePilot.reference")} value={note} maxLength={1000}
            onChange={event => setNote(event.target.value)} error={fieldErrors.note} />}
        </div>
        {!inline && !debtRepayment && !advance && methodSelect}
        {debtBefore !== null && !stale && <dl className="grid grid-cols-2 gap-3 rounded-control bg-surface-muted p-3 text-sm" aria-live="polite">
          <div className="min-w-0"><dt>{t("financePilot.debtBefore")}</dt><dd className="break-words font-semibold tabular-nums">{formatMoney(debtBefore / 100, currency, language)}</dd></div>
          <div className="min-w-0"><dt>{t("financePilot.debtAfter")}</dt><dd className="break-words font-semibold tabular-nums">{debtAfter === null ? "—" : formatMoney(debtAfter / 100, currency, language)}</dd></div>
        </dl>}
        {mixed && <>
          {extraPayments.map((row, index) => <div key={row.key} className="space-y-2 rounded-control border border-platforma-border p-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <Input label={t("payments.tenderAmount", { number: index + 2, currency })} value={row.amount}
                inputMode="decimal" maxLength={16} error={fieldErrors[row.key]} required onChange={event => {
                  setExtraPayments(current => current.map(item => item.key === row.key ? { ...item, amount: event.target.value } : item));
                }} />
              <Select label={t("payments.tenderMethod", { number: index + 2 })} value={row.method} options={paymentOptions}
                onChange={event => setExtraPayments(current => current.map(item => item.key === row.key ? { ...item, method: event.target.value as PaymentMethod } : item))} />
            </div>
            <Button type="button" variant="ghost" onClick={() => {
              setDirty(true);
              setExtraPayments(current => current.filter(item => item.key !== row.key));
            }}>{t("payments.removeTender", { number: index + 2 })}</Button>
          </div>)}
          {extraPayments.length < 3 && <Button type="button" variant="secondary" onClick={() => {
            setDirty(true);
            setExtraPayments(current => [...current, { key: paymentSubmissionId(), amount: "", method: method === "cash" ? "card" : "cash" }]);
          }}>{t("payments.addTender")}</Button>}
          {mixedTotal !== null && <p className="font-medium tabular-nums" aria-live="polite">
            {t("payments.tenderTotal", { amount: formatMoney(mixedTotal, currency, language) })}
          </p>}
        </>}
        {canRecordReceived && <label className="flex min-h-11 items-center gap-2 text-sm">
          <input className="platforma-focus-ring h-5 w-5 shrink-0 accent-brand-600" type="checkbox" checked={alreadyReceived}
            onChange={event => { setAlreadyReceived(event.target.checked); setFieldErrors({}); }} />
          {t("paymentReview.alreadyReceived")}
        </label>}
        {recordReceived && <div className="space-y-3">
          {rows.map((row, index) => <Input key={row.key} required maxLength={250}
            label={t("paymentReview.reference", { number: index + 1, method: t(`payments.method.${row.method}`) })}
            value={references[row.key] ?? ""} onChange={event =>
              setReferences(current => ({ ...current, [row.key]: event.target.value }))} />)}
          <p className="text-sm">{t("paymentReview.reviewNotice")}</p>
        </div>}
        {original && <Textarea label={t("payments.reason")} value={reason} maxLength={500} required error={fieldErrors.reason} onChange={(e) => setReason(e.target.value)} />}
        {!showReference && <Textarea label={t("payments.note")} value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />}
        {advance && <p className="text-sm text-platforma-muted">{t("financePilot.advanceUnapplied")}</p>}
        <p className="text-sm text-platforma-muted">{t("payments.manualNotice")}</p>
      </fieldset>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" disabled={mutation.isPending} onClick={() => void close()}>{t("common.cancel")}</Button>
        <Button type="submit" disabled={stale || obsoletePreparation} variant={original ? "warning" : "primary"} isLoading={mutation.isPending}>{t(uncertain ? "common.retry" : advance ? "financePilot.acceptAdvance" : original ? "payments.recordRefund" : "payments.record")}</Button>
      </div>
    </form>;
  if (inline) {
    return <section aria-label={title} data-testid="payment-form" className="min-w-0 space-y-4 rounded-card border border-platforma-border bg-surface p-4">
      <h3 className="font-semibold">{title}</h3>
      {form}
    </section>;
  }
  return <Modal open title={title} onClose={() => void close()} size="md" closeOnBackdrop={false} testId="payment-form">
    {form}
  </Modal>;
}
