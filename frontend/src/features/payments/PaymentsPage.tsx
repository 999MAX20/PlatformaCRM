import { useSectionQueryFailure } from "../../components/ui/SectionReadFailure";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { paymentsApi, type Payment, type PaymentOption } from "../../api/payments";
import { getApiErrorMessage } from "../../api/client";
import { Link, useSearchParams } from "react-router";
import { clientsApi } from "../../api/clients";
import { ClientPicker } from "../../components/forms/ClientPicker";
import { usePageHeader } from "../../components/layout/PageHeaderContext";
import { Button } from "../../components/ui/Button";
import { DateRangePicker } from "../../components/ui/DateRangePicker";
import { Input } from "../../components/ui/Input";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, ForbiddenState, LoadingState } from "../../components/ui/StateViews";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { useAuth } from "../auth/AuthProvider";
import { canViewFinanceAmounts, hasPermission } from "../../lib/permissions";
import { useI18n } from "../../lib/i18n";
import { dateInTimeZone, formatDateTime, formatMoney } from "../../lib/format";
import { KeepPaymentRemainderDialog } from "./KeepPaymentRemainderDialog";
import { PaymentEntityPicker } from "./PaymentEntityPicker";
import { PaymentDocumentButton } from "./PaymentDocumentButton";
import { PaymentForm } from "./PaymentForm";

export function PaymentsPage() {
  const { business, isLoading, error } = useActiveBusiness();
  const { user } = useAuth();
  const { t } = useI18n();
  const [params] = useSearchParams();
  const clientId = params.get("client");
  const payment = params.get("payment");
  const allowed = hasPermission(user, business?.id, "payments") && hasPermission(user, business?.id, "clients");
  const client = useQuery({
    queryKey: ["payments-client", business?.id, clientId],
    queryFn: () => clientsApi.get(Number(clientId)),
    enabled: allowed && clientId !== null && /^[1-9]\d*$/.test(clientId),
  });
  if (isLoading) return <LoadingState />;
  if (error) return <ErrorState error={error} />;
  if (!allowed || !business || (clientId !== null && !/^[1-9]\d*$/.test(clientId)) || (payment !== null && !/^[1-9]\d{0,18}$/.test(payment))) return <ForbiddenState />;
  if (clientId && client.isPending) return <LoadingState />;
  if (client.error) return <ErrorState error={client.error} onReadRetry={() => client.refetch({ cancelRefetch: false })} retrying={client.isFetching} />;
  return <PaymentsWorkspace key={`${business.id}-${user?.id}-${clientId || "all"}-${payment || "all"}`}
    client={client.data ? { id: client.data.id, label: client.data.full_name } : undefined}
    payment={payment ?? undefined} />;
}

function PaymentsWorkspace({ client, payment }: { client?: PaymentOption; payment?: string }) {
  const { t, language } = useI18n();
  const { business } = useActiveBusiness();
  const { user } = useAuth();
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("");
  const [method, setMethod] = useState("");
  const [pickedClient, setPickedClient] = useState("");
  const [pickedAppointment, setPickedAppointment] = useState<PaymentOption | null>(null);
  const [range, setRange] = useState({ from: "", to: "" });
  const sentinel = useRef<HTMLDivElement>(null);
  const { setPageHeader } = usePageHeader();
  const [form, setForm] = useState<"receipt" | Payment | null>(null);
  const [remainder, setRemainder] = useState<Payment | null>(null);
  const [saved, setSaved] = useState(false);
  const canView = hasPermission(user, business?.id, "payments") && hasPermission(user, business?.id, "clients");
  const canCreate = canView && hasPermission(user, business?.id, "payments", "create");
  const canDownloadDocument = canViewFinanceAmounts(user, business?.id);
  const paymentClient = client?.id ?? (pickedClient ? Number(pickedClient) : undefined);
  const canFilterAppointment = Boolean(paymentClient && hasPermission(user, business?.id, "appointments"));
  const appointment = canFilterAppointment ? pickedAppointment?.id : undefined;
  useEffect(() => {
    const timer = window.setTimeout(() => { setQuery(search); }, 250);
    return () => window.clearTimeout(timer);
  }, [search]);
  const payments = useInfiniteQuery({
    queryKey: ["client-payments", "infinite", business?.id, user?.id, paymentClient, appointment, query, kind, method, range, payment],
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) => paymentsApi.list({ business: business!.id, client: paymentClient, q: query, kind,
      page: pageParam, method, start: range.from || undefined, end: range.to || undefined, payment, appointment }, signal),
    getNextPageParam: (lastPage, _pages, pageParam) => lastPage.next ? pageParam + 1 : undefined,
    enabled: canView,
  });
  const { hasNextPage, isFetching, isError, fetchNextPage } = payments;
  useEffect(() => {
    setPageHeader({ title: t("payments.title") });
    return () => setPageHeader(null);
  }, [setPageHeader, t]);
  useEffect(() => {
    if (!sentinel.current || !hasNextPage || isFetching || isError) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) void fetchNextPage();
    }, { rootMargin: "240px" });
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [hasNextPage, isFetching, isError, fetchNextPage]);
  const sectionFailure = useSectionQueryFailure(payments);
  if (sectionFailure && !payments.isFetchNextPageError) return sectionFailure;
  return <>
    <section data-testid="payments-journal" aria-label={t("payments.title")} className="min-w-0 space-y-4">
      <h1 className="sr-only">{t("payments.title")}</h1>
      {client && <p className="break-words text-sm text-platforma-muted">{client.label}</p>}
      <div className="space-y-4">
        {!canView ? <ForbiddenState /> : <>
          <div data-testid="payments-toolbar" className="flex min-w-0 flex-wrap items-end gap-3 [&>*]:min-w-0">
            {!client && business?.cash_shifts_enabled && <Link to="/app/finance/shifts"
              className="platforma-focus-ring inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4">{t("cashShifts.title")}</Link>}
            <div className="w-full sm:w-64"><Input label={t("payments.search")} value={search} maxLength={200} onChange={(e) => setSearch(e.target.value)} /></div>
            {!client && <div className="w-full sm:w-64">
              <ClientPicker businessId={business!.id} value={pickedClient} showClientNumber onChange={value => {
                setPickedClient(value);
                setPickedAppointment(null);
              }} />
            </div>}
            {canFilterAppointment && <div className="w-full sm:w-64">
              <PaymentEntityPicker key={paymentClient} businessId={business!.id} kind="appointment" clientId={paymentClient}
                value={pickedAppointment} onChange={setPickedAppointment} showSelectedId />
              {pickedAppointment && <Button type="button" variant="ghost" className="mt-1"
                aria-label={`${t("common.clearSelection")}: ${t("payments.appointment")}`} onClick={() => setPickedAppointment(null)}>
                {t("common.clearSelection")}
              </Button>}
            </div>}
            <div className="w-full sm:w-52"><Select label={t("payments.kind")} value={kind} onChange={(e) => { setKind(e.target.value); }} options={[
              { value: "", label: t("payments.all") }, { value: "receipt", label: t("payments.receipt") }, { value: "refund", label: t("payments.refundKind") },
            ]} /></div>
            <div className="w-full sm:w-auto"><DateRangePicker label={t("analyticsWorkspace.period")} value={range}
              today={dateInTimeZone(new Date(), business?.timezone)} onChange={setRange} /></div>
            <div className="w-full sm:w-52"><Select label={t("payments.method")} value={method} onChange={event => setMethod(event.target.value)}
              options={[{ value: "", label: t("payments.all") }, ...["cash", "card", "transfer", "other"].map(value => ({
                value, label: t(`payments.method.${value}`),
              }))]} /></div>
            {canCreate && <Button type="button" className="min-h-11" onClick={() => { setForm("receipt"); setSaved(false); }} data-testid="payment-add"><Plus aria-hidden size={18} />{t("payments.add")}</Button>}
          </div>
          {payment && <Link to={client ? `/app/payments?client=${client.id}` : "/app/payments"}
            className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4">{t("payments.title")} · {t("payments.all")}</Link>}
          {saved && <p role="status" className="text-sm text-platforma-success">{t("payments.saved")}</p>}
          {payments.isLoading && <LoadingState />}
          {payments.error && !payments.isFetchNextPageError && <ErrorState error={payments.error} message={getApiErrorMessage(payments.error)} action={<Button variant="secondary" onClick={() => void payments.refetch()}>{t("common.retry")}</Button>} />}
          {!payments.isFetching && !payments.error && payments.data?.pages[0]?.count === 0 && <EmptyState title={t("payments.empty")} description={t("payments.emptyText")} />}
          {payments.data && <ul className="space-y-3" aria-label={t("payments.title")}>
            {payments.data.pages.flatMap(page => page.results).map((payment) => <li key={payment.id} className="space-y-3 rounded-card border border-platforma-border bg-surface-card p-4" data-testid={`payment-row-${payment.id}`}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0"><p className="break-words font-semibold">{payment.client_name}</p><p className="text-sm text-platforma-muted">#{payment.id} · {t(payment.kind === "refund" ? "payments.refundKind" : payment.remainder_review?.state === "pending"
                  ? "financeBalances.pending_review" : payment.advance_branch ? "financePilot.advanceReceipt" : "payments.receipt")}{payment.original ? ` · #${payment.original}` : ""}</p></div>
                <strong className="break-all text-lg tabular-nums">{payment.kind === "refund" ? "−" : "+"}{payment.amount} {payment.currency}</strong>
              </div>
              <dl className="grid gap-2 text-sm sm:grid-cols-2">
                <div><dt className="text-platforma-muted">{t("payments.date")}</dt><dd>{formatDateTime(payment.occurred_at)}</dd></div>
                <div><dt className="text-platforma-muted">{t("payments.method")}</dt><dd>{t(`payments.method.${payment.method}`)}</dd></div>
                <div><dt className="text-platforma-muted">{t("payments.source")}</dt><dd>{t(payment.source === "manual" ? "payments.manual" : "payments.integration")}</dd></div>
                <div><dt className="text-platforma-muted">{t("payments.actor")}</dt><dd className="break-words">{payment.actor_name || "—"} · {formatDateTime(payment.created_at)}</dd></div>
                {payment.link && <div><dt className="text-platforma-muted">{t("payments.link")}</dt><dd>{t(payment.link.kind === "plan" ? "plans.plan" : `payments.${payment.link.kind}`)} #{payment.link.id}</dd></div>}
                {Number(payment.refunded_amount) > 0 && <div><dt className="text-platforma-muted">{t("payments.refunded")}</dt><dd>{payment.refunded_amount} {payment.currency}</dd></div>}
              </dl>
              {(payment.note || payment.reason) && <p className="whitespace-pre-wrap break-words text-sm">{payment.reason || payment.note}</p>}
              <div className="flex flex-wrap items-start gap-2">
                {canDownloadDocument && payment.source === "manual" && <PaymentDocumentButton payment={payment} />}
                {payment.remainder_review?.state === "pending" && <p className="text-sm text-platforma-warning">
                  {t("paymentReview.pending", { amount: formatMoney(payment.remainder_review.balance, payment.currency, language) })}
                </p>}
                {payment.remainder_review?.can_keep && <Button type="button" variant="secondary" onClick={() => setRemainder(payment)}>
                  {t("paymentReview.keep")}</Button>}
                {payment.can_refund && <Button type="button" variant="secondary" onClick={() => { setForm(payment); setSaved(false); }}>{t("payments.refund")}</Button>}
              </div>
            </li>)}
          </ul>}
          <div ref={sentinel} aria-hidden="true" className="h-px" />
          {payments.isFetchingNextPage && <LoadingState />}
          {payments.isFetchNextPageError && <ErrorState error={payments.error} action={<Button variant="secondary" onClick={() => void payments.fetchNextPage()}>{t("common.retry")}</Button>} />}
        </>}
      </div>
    </section>
    {form && business && <PaymentForm businessId={business.id} currency={business.currency} initialClient={client}
      original={form === "receipt" ? undefined : form} canLinkDeal={hasPermission(user, business.id, "deals")}
      canLinkAppointment={hasPermission(user, business.id, "appointments")} onClose={() => setForm(null)}
      onSaved={() => { setForm(null); setSaved(true); }} />}
    {remainder && <KeepPaymentRemainderDialog payment={remainder} onClose={() => setRemainder(null)} />}
  </>;
}
