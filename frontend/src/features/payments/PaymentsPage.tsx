import { normalizeAppError } from "../../api/appError";
import { getSectionErrorScene, useSectionQueryFailure } from "../../components/ui/SectionReadFailure";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { ArrowDownLeft, Plus, Undo2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { paymentsApi, type Payment, type PaymentOption } from "../../api/payments";
import { Link, useSearchParams } from "react-router";
import { clientsApi } from "../../api/clients";
import { ClientPicker } from "../../components/forms/ClientPicker";
import { FinanceScreen, FinanceSearch, FiltersDialog, Records } from "../analytics/finance/FinancePanels";
import { Figure } from "../analytics/finance/FinanceControls";
import { decimal, tiyn } from "../analytics/finance/financeModel";
import { exactFinanceAmounts } from "../analytics/financeAmounts";
import { Button } from "../../components/ui/Button";
import { DateRangePicker } from "../../components/ui/DateRangePicker";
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
  const empty = { kind: "", method: "", pickedClient: "", pickedAppointment: null as PaymentOption | null };
  const [filters, setFilters] = useState(empty);
  const [draft, setDraft] = useState(empty);
  const { kind, method, pickedClient, pickedAppointment } = filters;
  const draftClient = client?.id ?? (draft.pickedClient ? Number(draft.pickedClient) : undefined);
  const [range, setRange] = useState({ from: "", to: "" });
  const sentinel = useRef<HTMLDivElement>(null);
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
    enabled: canView, gcTime: 0, retry: false,
  });
  const { hasNextPage, isFetching, isError, fetchNextPage } = payments;
  useEffect(() => {
    if (!sentinel.current || !hasNextPage || isFetching || isError) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) void fetchNextPage();
    }, { rootMargin: "240px" });
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [hasNextPage, isFetching, isError, fetchNextPage]);
  const sectionFailure = useSectionQueryFailure(payments);
  if (sectionFailure) return sectionFailure;
  if (payments.error && normalizeAppError(payments.error).category === "authentication") {
    return <ErrorState inFlow error={payments.error} />;
  }
  const retryNext = () => fetchNextPage({ cancelRefetch: false });
  const nextPageUnavailable = payments.isFetchNextPageError && getSectionErrorScene(payments.error) === "503";
  const rows = payments.data?.pages.flatMap(page => page.results) ?? [];
  const count = payments.data?.pages[0]?.count;
  const currency = rows[0]?.currency;
  const singleCurrency = rows.length > 0 && rows.every(row => row.currency === currency && /^\d+(\.\d{1,2})?$/.test(row.amount));
  const money = (value: string, unit: string) => unit === "KZT" ? exactFinanceAmounts(language).money(value) : value + " " + unit;
  const sum = (type: Payment["kind"]) => rows.reduce((total, row) =>
    row.kind === type ? total + tiyn(row.amount) : total, 0n);
  const received = singleCurrency ? sum("receipt") : 0n, refunded = singleCurrency ? sum("refund") : 0n;
  const scopeLabel = count !== rows.length ? `${t("fin.included")} (${rows.length})` : undefined;
  const amount = (value: bigint) => singleCurrency ? money(decimal(value), currency) : "—";
  const active = Boolean(kind || method || pickedClient || pickedAppointment);
  const clear = () => { setDraft(empty); setFilters(empty); };
  return <>
    <FinanceScreen title={t("fin.payments")} testId="payments-journal" subtitle={client?.label}
      actions={canCreate && <Button onClick={() => { setForm("receipt"); setSaved(false); }} data-testid="payment-add">
        <Plus aria-hidden size={17} />{t("financePilot.accept")}</Button>}>
      {payment && <Link className="fin-ctrl" to={client ? `/app/payments?client=${client.id}` : "/app/payments"}>{t("fin.allPayments")}</Link>}
      {saved && <p role="status" className="text-sm text-platforma-success">{t("payments.saved")}</p>}
      {rows.length > 0 && <div className="fin-stats fin-totals">
        <Figure title={t("financeCashflow.receipts")} value={amount(received)} hint={scopeLabel} />
        <Figure title={t("financeCashflow.refunds")} value={amount(refunded)} hint={scopeLabel} />
        <Figure title={t("fin.netPaid")} value={amount(received - refunded)} hint={scopeLabel} accent />
        <Figure title={t("fin.operations")} value={String(count ?? rows.length)} />
      </div>}
      <section className="fin-group">
        <div className="fin-bar" data-testid="payments-toolbar">
          <h2>{t("fin.register")}</h2>
          <div className="fin-tools">
            <FinanceSearch label={t("payments.search")} value={search} onChange={setSearch} />
            <FiltersDialog applied={active} onOpen={() => setDraft(filters)} onReset={clear} onApply={() => setFilters(draft)}>
              {!client && <ClientPicker businessId={business!.id} value={draft.pickedClient} showClientNumber
                onChange={value => setDraft({ ...draft, pickedClient: value, pickedAppointment: null })} />}
              {Boolean(draftClient && hasPermission(user, business?.id, "appointments")) && <div>
                <PaymentEntityPicker key={draftClient} businessId={business!.id} kind="appointment" clientId={draftClient}
                  value={draft.pickedAppointment} onChange={value => setDraft(prev => ({ ...prev, pickedAppointment: value }))} showSelectedId />
                {draft.pickedAppointment && <Button type="button" variant="ghost" onClick={() => setDraft({ ...draft, pickedAppointment: null })}>
                  {t("common.clearSelection")}</Button>}
              </div>}
              <Select label={t("payments.method")} value={draft.method} onChange={event => setDraft({ ...draft, method: event.target.value })}
                options={[{ value: "", label: t("payments.all") }, ...["cash", "card", "transfer", "other"].map(value => ({
                  value, label: t(`payments.method.${value}`),
                }))]} />
            </FiltersDialog>
          </div>
        </div>
        <div className="fin-bar">
          <div className="fin-tools">
            <DateRangePicker label={t("analyticsWorkspace.period")} value={range}
              today={dateInTimeZone(new Date(), business?.timezone)} onChange={setRange} />
            <Select label={t("payments.kind")} value={kind} onChange={event => setFilters({ ...filters, kind: event.target.value })}
              options={[{ value: "", label: t("payments.all") }, { value: "receipt", label: t("payments.receipt") },
                { value: "refund", label: t("payments.refundKind") }]} />
          </div>
          {active && <div className="fin-tools">
            {pickedClient && <span>{t("common.client")} №{pickedClient}</span>}
            {pickedAppointment && <span>{t("payments.appointment")} №{pickedAppointment.id}</span>}
            {method && <span>{t(`payments.method.${method}`)}</span>}
            <Button variant="ghost" onClick={clear}>{t("common.reset")}</Button>
          </div>}
        </div>
        {payments.isLoading && <LoadingState />}
        {!payments.isFetching && !payments.error && count === 0 && <EmptyState title={t("payments.empty")} description={t("payments.emptyText")} />}
        {rows.length > 0 && <Records label={t("payments.title")} rows={rows} rowKey={row => row.id} rowTestId={row => `payment-row-${row.id}`}
          columns={[
            { title: t("fin.operation"), width: "23%", cell: row => <div className="fin-party">
              {row.kind === "refund" ? <Undo2 size={17} className="fin-loss" aria-hidden /> : <ArrowDownLeft size={17} className="fin-gain" aria-hidden />}
              <div><strong>{row.client_name}</strong>
                <span className="fin-caption-line">{t(row.kind === "refund" ? "payments.refundKind" : row.remainder_review?.state === "pending" ? "financeBalances.pending_review" : row.advance_branch ? "financePilot.advanceReceipt" : "payments.receipt")} #{row.id}</span>
                {row.original && <Link to={`/app/payments?client=${row.client}&payment=${row.original}`}>{t("payments.receipt")} #{row.original}</Link>}
              </div></div> },
            { title: t("payments.date"), width: "16%", cell: row => <>{formatDateTime(row.occurred_at, business?.timezone, true, language)}
              <small className="fin-caption-line">{t("payments.actor")} {row.actor_name || "—"}<br/>{formatDateTime(row.created_at, business?.timezone, true, language)}</small></> },
            { title: t("payments.method"), width: "13%", cell: row => <>{t(`payments.method.${row.method}`)}
              <small className="fin-caption-line">{t("payments.source")} {t(row.source === "manual" ? "payments.manual" : "payments.integration")}</small></> },
            { title: t("fin.basis"), cell: row => <>{row.link && <strong>{t(row.link.kind === "plan" ? "plans.plan" : `payments.${row.link.kind}`)} #{row.link.id}</strong>}
              <span className="fin-caption-line whitespace-pre-wrap">{row.reason || row.note || (!row.link && "—")}</span></> },
            { title: t("payments.amount"), numeric: true, width: "15%", cell: row => <>
              <span className={row.kind === "refund" ? "fin-amount fin-loss" : "fin-amount fin-gain"}>
                {row.kind === "refund" ? "−" : "+"}{money(row.amount, row.currency)}</span>
              {/[1-9]/.test(row.refunded_amount) && <small className="fin-caption-line">{t("payments.refunded")} {money(row.refunded_amount, row.currency)}</small>}</> },
            { title: t("fin.actions"), width: "17%", cell: row => <div className="fin-row-actions">
              {canDownloadDocument && row.source === "manual" && <PaymentDocumentButton payment={row} />}
                {row.remainder_review?.state === "pending" && <p className="text-sm text-platforma-warning">
                  {t("paymentReview.pending", { amount: formatMoney(row.remainder_review.balance, row.currency, language) })}
                </p>}
                {row.remainder_review?.can_keep && <Button type="button" variant="secondary" onClick={() => setRemainder(row)}>
                  {t("paymentReview.keep")}</Button>}
              {row.can_refund && <Button type="button" variant="ghost" onClick={() => { setForm(row); setSaved(false); }}>{t("payments.refund")}</Button>}
            </div> },
          ]} />}
        <div ref={sentinel} aria-hidden="true" className="h-px" />
        {payments.isFetchingNextPage && <LoadingState />}
        {payments.isFetchNextPageError && <ErrorState inFlow error={payments.error} retrying={isFetching}
          title={nextPageUnavailable ? t("fin.morePaymentsFailed") : undefined}
          message={nextPageUnavailable ? t("fin.morePaymentsHint") : undefined}
          onReadRetry={retryNext}
          action={nextPageUnavailable &&
            <Button variant="secondary" isLoading={isFetching} onClick={retryNext}>{t("common.retry")}</Button>} />}
      </section>
    </FinanceScreen>
    {form && business && <PaymentForm businessId={business.id} currency={business.currency} initialClient={client}
      original={form === "receipt" ? undefined : form} canLinkDeal={hasPermission(user, business.id, "deals")}
      canLinkAppointment={hasPermission(user, business.id, "appointments")} onClose={() => setForm(null)}
      onSaved={() => { setForm(null); setSaved(true); }} />}
    {remainder && <KeepPaymentRemainderDialog payment={remainder} onClose={() => setRemainder(null)} />}
  </>;
}
