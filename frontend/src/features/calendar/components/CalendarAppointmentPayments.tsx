import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { AppointmentPaymentsUnavailable, paymentsApi, type Payment } from "../../../api/payments";
import { normalizeAppError } from "../../../api/appError";
import { Button } from "../../../components/ui/Button";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { useActiveBusiness } from "../../../hooks/useBusiness";
import { isManualDentalFinance } from "../../../lib/financePilot";
import { formatDateTime, formatMoney } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import type { Appointment, Client } from "../../../types";
import { PaymentForm, type PaymentPreparation } from "../../payments/PaymentForm";
import { calendarAppointmentPaymentQuery, netAppointmentPayment } from "./calendarAppointmentPaymentQuery";
import { VisitCalculationPanel } from "./VisitCalculationPanel";
import { StandaloneAdvanceDialog } from "./StandaloneAdvanceDialog";

export function CalendarAppointmentPayments({ appointment, client, userId, timeZone, currency, dental, canCreate, canViewPlan, preparation, discardPreparation, onPreparationUsed, onFormOpen }: {
  appointment: Appointment; client: Client; userId: number; timeZone: string; currency: string;
  dental: boolean; canCreate: boolean; canViewPlan: boolean; onFormOpen: (open: boolean) => void;
  preparation?: PaymentPreparation; discardPreparation?: ReactNode; onPreparationUsed?: () => void;
}) {
  const { t, language } = useI18n();
  const { business } = useActiveBusiness();
  const manualFinance = business?.id === appointment.business && isManualDentalFinance(business);
  const [page, setPage] = useState(1);
  const [calculationEditing, setCalculationEditing] = useState(false);
  const [advanceOpen, setAdvanceOpen] = useState(false);
  const [editor, setEditor] = useState<{ kind: "receipt"; amount?: string; preparation?: PaymentPreparation } | { kind: "refund"; payment: Payment } | null>(null);
  const journal = useQuery(calendarAppointmentPaymentQuery(appointment, client.id, userId, page));
  const queryClient = useQueryClient();
  const calculationKey = ["visit-calculation", appointment.business, appointment.id, userId];
  const canLoadCalculation = dental && appointment.status === "completed" && !appointment.visit_plan;
  const calculation = useQuery({ queryKey: calculationKey,
    queryFn: ({ signal }) => paymentsApi.visitCalculation({ business: appointment.business, appointment: appointment.id }, signal),
    enabled: canLoadCalculation, retry: false });
  useEffect(() => {
    onFormOpen((editor !== null || calculationEditing) && !journal.error);
    return () => onFormOpen(false);
  }, [editor, calculationEditing, journal.error, onFormOpen]);

  if (journal.isPending) return <LoadingState />;
  if (journal.error) return <ErrorState inFlow error={journal.error}
    message={journal.error instanceof AppointmentPaymentsUnavailable ? t("calendar.card.paymentApiVersion") : undefined}
    action={journal.error instanceof AppointmentPaymentsUnavailable ? <Button variant="secondary" disabled={journal.isFetching}
      onClick={() => void journal.refetch({ cancelRefetch: false })}>{t("common.retry")}</Button> : undefined}
    onReadRetry={() => journal.refetch({ cancelRefetch: false })} retrying={journal.isFetching} />;
  const totals = journal.data.totals;
  const price = appointment.booked_price;
  const net = totals[0] ? netAppointmentPayment(totals[0]) : 0;
  const showVisitBalance = !appointment.visit_plan && price != null && totals.every(row => row.currency === currency)
    && (!canLoadCalculation || calculation.data?.state === "unavailable");
  const calculated = calculation.data?.state === "confirmed" || calculation.data?.state === "booked" ? calculation.data : undefined;
  const remaining = calculated ? Number(calculated.remaining) :
    showVisitBalance ? Math.max(0, Math.round(Number(price) * 100) - net) / 100 : 0;
  return <section className="space-y-5">
    {calculation.isLoading && <LoadingState />}
    {calculation.error && normalizeAppError(calculation.error).status !== 403 && <ErrorState inFlow error={calculation.error}
      onReadRetry={() => calculation.refetch()} retrying={calculation.isFetching} />}
    {calculation.data && calculation.data.state !== "unavailable" && <VisitCalculationPanel key={calculation.data.source_version}
      data={calculation.data} business={appointment.business} appointment={appointment.id} onEditing={setCalculationEditing}
      onConfirmed={result => queryClient.setQueryData(calculationKey, result)} />}
    {preparation && <div className="flex flex-wrap items-start justify-between gap-2 rounded-card bg-surface-muted p-4 text-sm">
      <div className="min-w-0 space-y-1 break-words">
        <h3 className="font-semibold">{t("medical.booking.draft.paymentPreparation")}</h3>
        <p>{[preparation.amount && formatMoney(preparation.amount, currency, language), t(`payments.method.${preparation.method}`)].filter(Boolean).join(" · ")}</p>
        {preparation.note && <p className="whitespace-pre-wrap text-platforma-subtle">{preparation.note}</p>}
      </div>
      {discardPreparation}
    </div>}
    {showVisitBalance ? <dl className="grid gap-3 rounded-card bg-surface-muted p-4 sm:grid-cols-3" aria-label={t("calendar.card.payment")}>
      {[["calendar.card.price", Number(price)], ["calendar.card.paid", net / 100], ["planMoney.remaining", remaining]].map(([label, value]) =>
        <div key={label}><dt className="text-sm text-platforma-subtle">{t(String(label))}</dt><dd className="text-lg font-semibold tabular-nums">{formatMoney(value, currency, language)}</dd></div>)}
    </dl> : !calculated && totals.length > 0 ? <dl className="flex flex-wrap gap-4 rounded-card bg-surface-muted p-4">{totals.map(row =>
      <div key={row.currency}><dt className="text-sm text-platforma-subtle">{t("calendar.card.paid")} · {row.currency}</dt><dd className="text-lg font-semibold tabular-nums">{formatMoney(netAppointmentPayment(row) / 100, row.currency, language)}</dd></div>)}</dl> : null}
    <h3 className="font-semibold">{t("calendar.card.paymentHistory")}</h3>
    {journal.data.results.length ? <ul className="divide-y divide-platforma-border rounded-card border border-platforma-border px-4">{journal.data.results.map(row =>
      <li key={row.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3 text-sm">
        <div><time dateTime={row.occurred_at}>{formatDateTime(row.occurred_at, timeZone, false, language)}</time>
          <span className="text-platforma-subtle"> · {t(`payments.method.${row.method}`)} · {t(row.kind === "receipt" ? "payments.receipt" : "payments.refundKind")}</span></div>
        <div className="flex flex-wrap items-center gap-3">
          <strong className="tabular-nums">{formatMoney(row.amount, row.currency, language)}</strong>
          {row.can_refund && <Button variant="secondary" type="button" onClick={() => setEditor({ kind: "refund", payment: row })}>{t("payments.refund")}</Button>}
        </div>
      </li>)}</ul> : <p className="text-sm text-platforma-subtle">{t("payments.empty")}</p>}
    {(journal.data.previous || journal.data.next) && <div className="flex flex-wrap gap-2">
      <Button variant="secondary" disabled={!journal.data.previous} onClick={() => setPage(current => current - 1)}>{t("pagination.previous")}</Button>
      <Button variant="secondary" disabled={!journal.data.next} onClick={() => setPage(current => current + 1)}>{t("pagination.next")}</Button>
    </div>}
    <div className="flex flex-wrap justify-end gap-2 border-t border-platforma-border pt-4">
      {appointment.visit_plan ? canViewPlan && <Link className="entity-text-link" to={`/app/appointments?view=plans&plan=${appointment.visit_plan}`}>{t("calendar.card.openPlan")}</Link>
        : canCreate && (!calculated || calculated.currency === currency) && !calculationEditing && !client.is_archived && !appointment.is_archived && <>
          {preparation && <Button variant="secondary" onClick={() => setEditor({ kind: "receipt", preparation })}>{t("medical.booking.draft.openPaymentPreparation")}</Button>}
          <Button variant={remaining > 0 ? "secondary" : "primary"} onClick={() => setEditor({ kind: "receipt" })}>{t("payments.add")}</Button>
          {remaining > 0 && <Button onClick={() => setEditor({ kind: "receipt", amount: remaining.toFixed(2) })}>{t("calendar.card.payRemaining")}</Button>}
          {manualFinance && calculated?.remaining != null && <Button variant="secondary" onClick={() => setAdvanceOpen(true)}>
            {t("standaloneAdvance.title")}</Button>}
        </>}
    </div>
    {editor && <PaymentForm businessId={appointment.business} currency={editor.kind === "receipt" ? currency : editor.payment.currency}
      inline={editor.kind === "receipt" && manualFinance}
      preparation={editor.kind === "receipt" ? editor.preparation : undefined}
      original={editor.kind === "refund" ? editor.payment : undefined} initialAmount={editor.kind === "receipt" ? editor.amount : undefined}
      initialClient={{ id: client.id, label: client.full_name }} fixedAppointment={{ id: appointment.id, label: appointment.service_name || t("medical.page.encounter") }}
      visitBalance={editor.kind === "receipt" && manualFinance ? calculated?.remaining : undefined}
      canLinkDeal={false} canLinkAppointment={false} allowMixedReceipt={dental && appointment.status === "completed" && !appointment.visit_plan} onClose={() => {
        if (editor.kind === "receipt" && editor.preparation) onPreparationUsed?.();
        setEditor(null);
      }} onSaved={() => {
        if (editor.kind === "receipt" && editor.preparation) onPreparationUsed?.();
      setEditor(null); setPage(1);
      if (canLoadCalculation) {
        void calculation.refetch();
      }
      }} />}
    {advanceOpen && <StandaloneAdvanceDialog business={appointment.business} appointment={appointment.id}
      onClose={() => setAdvanceOpen(false)} onSaved={() => { setAdvanceOpen(false); void calculation.refetch(); }} />}
  </section>;
}
