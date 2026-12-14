import { Plus, ReceiptText } from "lucide-react";
import { BookingAccount, BookingPaymentRow, PatientLedger } from "./BookingAccount";
import { BookingPaymentSummary, formatBookingMoney, useBookingReadFocus } from "./BookingPaymentSummary";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { AppointmentPaymentsUnavailable, paymentsApi, type Payment } from "../../../api/payments";
import { normalizeAppError } from "../../../api/appError";
import { Button } from "../../../components/ui/Button";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { useActiveBusiness } from "../../../hooks/useBusiness";
import { isManualDentalFinance } from "../../../lib/financePilot";
import { useI18n } from "../../../lib/i18n";
import { canViewFinanceAmounts, hasPermission } from "../../../lib/permissions";
import type { Appointment, Client } from "../../../types";
import { useAuth } from "../../auth/AuthProvider";
import { PaymentForm, type PaymentPreparation } from "../../payments/PaymentForm";
import { calendarAppointmentPaymentQuery, netAppointmentPayment } from "./calendarAppointmentPaymentQuery";
import { VisitCalculationPanel } from "./VisitCalculationPanel";
import { StandaloneAdvanceDialog } from "./StandaloneAdvanceDialog";

export function CalendarAppointmentPayments({ appointment, client, userId, timeZone, currency, dental, canCreate, canViewPlan, preparation, discardPreparation, onPreparationUsed, onFormOpen, openLedger }: {
  appointment: Appointment; client: Client; userId: number; timeZone: string; currency: string;
  openLedger: () => void; dental: boolean; canCreate: boolean; canViewPlan: boolean; onFormOpen: (open: boolean) => void;
  preparation?: PaymentPreparation; discardPreparation?: ReactNode; onPreparationUsed?: () => void;
}) {
  const { t, language } = useI18n();
  const { business } = useActiveBusiness();
  const { user } = useAuth();
  const [all, setAll] = useState(false);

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
  const focus = useBookingReadFocus<HTMLHeadingElement>(journal.isSuccess && !journal.isFetching);
  const calculationFocus = useBookingReadFocus<HTMLDivElement>(calculation.isSuccess && !calculation.isFetching);
  const retryJournal = () => focus.retry(() => journal.refetch({ cancelRefetch: false }));
  useEffect(() => {
    onFormOpen((editor !== null || calculationEditing) && !journal.error);
    return () => onFormOpen(false);
  }, [editor, calculationEditing, journal.error, onFormOpen]);

  if (journal.isPending) return <LoadingState />;
  if (journal.error) return <ErrorState inFlow error={journal.error}
    message={journal.error instanceof AppointmentPaymentsUnavailable ? t("calendar.card.paymentApiVersion") : undefined}
    action={journal.error instanceof AppointmentPaymentsUnavailable ? <Button variant="secondary" disabled={journal.isFetching}
      onClick={() => void retryJournal()}>{t("common.retry")}</Button> : undefined}
    onReadRetry={retryJournal} retrying={journal.isFetching} />;
  const totals = journal.data.totals;
  const price = appointment.booked_price;
  const net = totals[0] ? netAppointmentPayment(totals[0]) : 0;
  const showVisitBalance = !appointment.visit_plan && price != null && totals.every(row => row.currency === currency)
    && (!canLoadCalculation || calculation.data?.state === "unavailable");
  const calculated = calculation.data?.state === "confirmed" || calculation.data?.state === "booked" ? calculation.data : undefined;
  const remaining = calculated ? Number(calculated.remaining) :
    showVisitBalance ? Math.max(0, Math.round(Number(price) * 100) - net) / 100 : 0;
  const overpaid = showVisitBalance ? Math.max(0, net - Math.round(Number(price) * 100)) / 100 : 0;
  const canPrint = user?.id === userId && business?.id === appointment.business && canViewFinanceAmounts(user, appointment.business)
    && hasPermission(user, appointment.business, "payments");
  const canPost = canCreate && !client.is_archived && !appointment.is_archived && business?.id === appointment.business
    && (!dental || isManualDentalFinance(business));
  // BusinessSerializer exposes the dental financial-events switch through cash_shifts_enabled.
  // Reducing a confirmed charge requires manage, independently of receipt creation.
  const canCorrectPrice = canLoadCalculation && !editor && !calculation.error && !appointment.is_archived && !client.is_archived
    && business?.id === appointment.business && client.business === business.id && appointment.client === client.id
    && (appointment.service == null) === (appointment.booked_price == null)
    && business.cash_shifts_enabled === true && isManualDentalFinance(business)
    && user?.id === userId && canViewFinanceAmounts(user, business.id) && hasPermission(user, business.id, "payments", "manage");
  const day = new Intl.DateTimeFormat(language, { dateStyle: "short", timeZone });
  const time = new Intl.DateTimeFormat(language, { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone });
  const start = new Date(appointment.start_at);
  const end = new Date(appointment.end_at);
  return <section className="bk-payments">
    <div className="bk-dual">
    <section>
      <h3 ref={focus.target} tabIndex={-1}>{t("booking.visit")} №{appointment.id}</h3>
      <small>{[day.format(start), time.format(start) + "–" + time.format(end), appointment.resource_name].filter(Boolean).join(" / ")}</small>
    {calculation.isLoading && <LoadingState />}
    {calculation.error && normalizeAppError(calculation.error).status !== 403 && <ErrorState inFlow error={calculation.error}
      onReadRetry={() => calculationFocus.retry(() => calculation.refetch())} retrying={calculation.isFetching} />}
    {calculation.data && calculation.data.state !== "unavailable" && <div ref={calculationFocus.target} tabIndex={-1}>
      <VisitCalculationPanel key={calculation.data.source_version}
      data={calculation.data} business={appointment.business} appointment={appointment.id} onEditing={setCalculationEditing}
      correctPrice={canCorrectPrice ? paymentsApi.correctVisitPrice : undefined}
      onConfirmed={result => queryClient.setQueryData(calculationKey, result)} /></div>}
    {preparation && <div className="flex flex-wrap items-start justify-between gap-2 rounded-card bg-surface-muted p-4 text-sm">
      <div className="min-w-0 space-y-1 break-words">
        <h3 className="font-semibold">{t("medical.booking.draft.paymentPreparation")}</h3>
        <p>{[preparation.amount && formatBookingMoney(preparation.amount, currency, language), t(`payments.method.${preparation.method}`)].filter(Boolean).join(" · ")}</p>
        {preparation.note && <p className="whitespace-pre-wrap text-platforma-subtle">{preparation.note}</p>}
      </div>
      {discardPreparation}
    </div>}
    {showVisitBalance ? <BookingPaymentSummary currency={currency} total={Number(price)} paid={net / 100}
      remaining={remaining} overpaid={overpaid} /> : !calculated && totals.length > 0 ? <dl className="flex flex-wrap gap-4 rounded-card bg-surface-muted p-4">{totals.map(row =>
      <div key={row.currency}><dt className="text-sm text-platforma-subtle">{t("calendar.card.paid")} · {row.currency}</dt><dd className="text-lg font-semibold tabular-nums">{formatBookingMoney(netAppointmentPayment(row) / 100, row.currency, language)}</dd></div>)}</dl> : null}
    {showVisitBalance && <div className="bk-line"><ReceiptText size={16} aria-hidden /><div className="flex-1"><strong>{appointment.service_name || appointment.booking_reason}</strong>
      <small>{t("visitCalculation.bookedPrice")}</small></div><span>{formatBookingMoney(Number(price), currency, language)}</span></div>}
    {!showVisitBalance && !totals.length && (!canLoadCalculation || calculation.data?.state === "unavailable") &&
      <p className="bk-empty">{t("booking.noPrice")}</p>}
    <div className="flex flex-wrap justify-end gap-1.5">
      {appointment.visit_plan ? canViewPlan && <Link className="entity-text-link" to={`/app/appointments?view=plans&plan=${appointment.visit_plan}`}>{t("calendar.card.openPlan")}</Link>
        : canPost && (!calculated || calculated.currency === currency) && !calculationEditing && !client.is_archived && !appointment.is_archived && <>
          {preparation && <Button variant="secondary" onClick={() => setEditor({ kind: "receipt", preparation })}>{t("medical.booking.draft.openPaymentPreparation")}</Button>}
          <Button variant={remaining > 0 ? "secondary" : "primary"} onClick={() => setEditor({ kind: "receipt" })}><Plus size={16} aria-hidden />{t("payments.add")}</Button>
          {remaining > 0 && <Button onClick={() => setEditor({ kind: "receipt", amount: remaining.toFixed(2) })}>{t("calendar.card.payRemaining")}</Button>}
          {manualFinance && calculated?.remaining != null && <Button variant="secondary" onClick={() => setAdvanceOpen(true)}>{t("standaloneAdvance.title")}</Button>}
        </>}
    </div>
    </section>
    <BookingAccount businessId={appointment.business} client={{id: client.id, label: client.full_name}}
      visit={appointment.id} allowPost={canPost && !calculationEditing && !client.is_archived && !appointment.is_archived} openLedger={openLedger} />
    </div>
    <section className="bk-payment-history">
      <h3>{t("booking.history")}</h3>
      <div className="bk-segment">
        <button type="button" aria-pressed={!all} onClick={() => setAll(false)}>{t("booking.byVisit")}</button>
        <button type="button" aria-pressed={all} onClick={() => setAll(true)}>{t("medical.booking.surface.byPatient")}</button>
      </div>
      {all ? <PatientLedger scope={{ business: appointment.business, client: client.id, user: userId, zone: timeZone }} /> : <>
    {journal.data.results.length ? journal.data.results.map(row =>
      <BookingPaymentRow key={row.id} row={row} zone={timeZone}
        canPrint={canPrint && row.business === appointment.business && row.client === client.id && !calculationEditing}
        refund={canPost && !calculationEditing ? payment => setEditor({ kind: "refund", payment }) : undefined} />)
      : <p className="bk-empty">{t("booking.noOperations")}</p>}
    {(journal.data.previous || journal.data.next) && <div className="flex flex-wrap gap-2">
      <Button variant="secondary" disabled={!journal.data.previous} onClick={() => setPage(current => current - 1)}>{t("pagination.previous")}</Button>
      <Button variant="secondary" disabled={!journal.data.next} onClick={() => setPage(current => current + 1)}>{t("pagination.next")}</Button>
    </div>}
      </>}
    </section>
    {editor && <PaymentForm booking businessId={appointment.business} currency={editor.kind === "receipt" ? currency : editor.payment.currency}
      manualVisit={editor.kind === "receipt" && Boolean(business && business.id === appointment.business && isManualDentalFinance(business))}
      preparation={editor.kind === "receipt" ? editor.preparation : undefined}
      original={editor.kind === "refund" ? editor.payment : undefined} initialAmount={editor.kind === "receipt" ? editor.amount : undefined}
      initialClient={{ id: client.id, label: client.full_name }}
      fixedAppointment={{ id: appointment.id, branchName: appointment.branch_name,
        label: `№ ${appointment.id} · ${appointment.service_name || appointment.booking_reason || t("medical.page.encounter")}` }}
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
