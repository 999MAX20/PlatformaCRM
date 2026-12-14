import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, Receipt, Undo2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { branchesApi } from "../../api/branches";
import { paymentsApi, type Payment } from "../../api/payments";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { formatDateTime } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { canViewFinanceAmounts, hasPermission } from "../../lib/permissions";
import { useAuth } from "../auth/AuthProvider";
import { formatBookingMoney } from "../calendar/components/BookingPaymentSummary";
import { PaymentDocumentButton } from "../payments/PaymentDocumentButton";
import { NativePdfButton } from "../medical/documents/NativePdfButton";
import { Field, Pager } from "./controls";
import { Block, Empty, Head, Row, Sheet, Switch, useWidth } from "./elements";
import { usePatientPage } from "./PatientScope";
import { numericId, patientOrigin, visitURL } from "./visitContext";
import { Balance } from "./patientDetails";
import { PaymentDetails } from "./VisitPayment";

function Journal() {
  const { t, language } = useI18n();
  const { user } = useAuth();
  const { selected, recent, next, userId, client, zone } = usePatientPage();
  const { visit } = selected;
  const width = useWidth();
  const d = (key: string) => t(`dental.page.${key}`);
  const location = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  const page = numericId(params.get("page")) ?? 1;
  const size = Number(params.get("per"));
  const per = [10, 20, 50, 100].includes(size) ? size : 10;
  const options: Record<string, string> = { all: d("allFunds"), receipt: d("receipts"), refund: d("refunds"),
    ...(visit && { current: t("dental.page.byVisit", { id: visit.id }) }) };
  const requested = params.get("paymentKind") || "all";
  const kind = Object.prototype.hasOwnProperty.call(options, requested) ? requested : "all";
  const appointment = kind === "current" ? visit?.id : undefined;
  const amounts = canViewFinanceAmounts(user, client.business);
  const [expanded, set] = useState<number>();
  const allowed = user?.id === userId && hasPermission(user, client.business, "payments") && hasPermission(user, client.business, "clients");
  const query = useQuery({
    queryKey: ["client-payments", "patient-ledger", client.business, client.id, userId, page, per, kind, appointment, amounts],
    queryFn: ({ signal }) => paymentsApi.list({ business: client.business, client: client.id,
      page, page_size: per, q: "", appointment, kind: kind === "receipt" || kind === "refund" ? kind : "" }, signal),
    enabled: allowed, gcTime: 0, retry: false,
  });
  const records = query.isSuccess && allowed ? query.data.results : [];
  const rows = records.filter(row => row.client === client.id && row.business === client.business);
  const row = rows.find(item => item.id === expanded);
  const branches = useQuery({
    queryKey: ["branches", "dental-calendar", client.business, userId],
    queryFn: () => branchesApi.listAll({ business: client.business }),
    enabled: allowed && amounts && rows.some(item => item.advance_branch) && hasPermission(user, client.business, "appointments"),
    gcTime: 0, retry: false,
  });
  function move(page: number, choice = kind, count = per) {
    if (page === 1) params.delete("page"); else params.set("page", String(page));
    if (choice === "all") params.delete("paymentKind"); else params.set("paymentKind", choice);
    if (count === 10) params.delete("per"); else params.set("per", String(count));
    navigate({ search: params.toString() }, { state: location.state, replace: true, preventScrollReset: true });
  }
  const total = query.isSuccess ? query.data.count : 0;
  const maxPage = Math.max(1, Math.ceil(total / per));
  useEffect(() => {
    if (query.isSuccess && page > maxPage) move(maxPage);
  }, [query.isSuccess, maxPage, page]);
  useEffect(() => { set(undefined); }, [client.id, userId, location.key, query.isError]);
  const visible = [visit, next, ...recent];
  function branch(item: Payment) {
    const relation = item.link;
    if (relation?.kind === "appointment") return visible.find(v => v?.id === relation.id)?.branch_name;
    if (item.advance_branch && amounts && branches.isSuccess) return branches.data.find(b => b.id === item.advance_branch)?.name;
  }
  const type = (item: Payment) => t(item.kind === "refund" ? "payments.refundKind" : item.advance_branch ? "booking.advance" : "payments.receipt");
  const detail = (item: Payment) => [formatDateTime(item.occurred_at, zone, false, language), branch(item),
    t(`payments.method.${item.method}`)].filter(Boolean).join(" / ");
  const label = (item: Payment) => [type(item), item.link?.kind === "appointment" && t("dental.page.paymentFor", { id: item.link.id })].filter(Boolean).join(" ");
  const amount = (item: Payment) => (item.kind === "refund" ? "−" : "") + formatBookingMoney(item.amount, item.currency, language);
  const choose = (key: string) => move(1, key);
  const origin = visit ? patientOrigin(client.id, location.search, "payments", visit) : location.pathname + location.search;
  if (!allowed) return null;
  return <Block className="journal">
    <Head title={d("ledger")} />
    {width >= 790 || width > 550 && width < 720 ?
      <Switch name={d("transactions")} opts={options} value={kind} choose={choose} /> :
      <Field hide label={d("transactions")} value={kind} options={Object.entries(options)} onChange={choose} />}
    {query.isPending ? <div className="pv-native"><LoadingState /></div> : query.error ?
      <div className="pv-native"><ErrorState error={query.error} inFlow onReadRetry={() => query.refetch()} /></div> : <>
      {rows.map(item => <Row key={item.id} icon={item.kind === "refund" ? Undo2 : Receipt} label={label(item)}
        detail={detail(item)} onClick={() => set(item.id)}>
        {amounts && <strong className="pv-amount">{amount(item)}</strong>}
      </Row>)}
      {!rows.length && <Empty title={d("ledgerEmpty")} desc={d("ledgerHint")} />}
      <Pager label={d("transactions") + " · " + total} page={page} per={per} total={total} move={move} resize={count => move(1, kind, count)} />
    </>}
    {row && <Sheet title={t("dental.page.paymentRow", { id: row.id })} desc={detail(row)} onClose={() => set(undefined)}
      footer={<Link className="act" to={"/app/payments?client=" + client.id}>{d("paymentSource")}</Link>}>
      <dl className="pairs">
        <div><dt>{d("paidDetail")}</dt><dd>{type(row)}</dd></div>
        {amounts && <div><dt>{d("posted")}</dt><dd>{amount(row)}</dd></div>}
        <div><dt>{d("when")}</dt><dd>{formatDateTime(row.occurred_at, zone, true, language)}</dd></div>
        <div><dt>{d("method")}</dt><dd>{t(`payments.method.${row.method}`)}</dd></div>
        {branch(row) && <div><dt>{t("medical.branch")}</dt><dd>{branch(row)}</dd></div>}
        {row.actor_name && <div><dt>{d("cashier")}</dt><dd>{row.actor_name}</dd></div>}
        {!!row.original && <div><dd>{t("dental.page.receiptNumber", { id: row.original })}</dd></div>}
        {row.link && row.link.kind !== "appointment" && <div><dd>{t(row.link.kind === "plan" ? "dental.page.planLabel" : "dental.page.dealLabel",
          { id: row.link.id })}</dd></div>}
        {amounts && row.reason && <div><dt>{d("refundReason")}</dt><dd>{row.reason}</dd></div>}
        {amounts && row.note && <div><dt>{t("crmCard.notes")}</dt><dd>{row.note}</dd></div>}
      </dl>
      {row.link?.kind === "appointment" && hasPermission(user, client.business, "appointments") &&
        <Link className="act link" to={row.link.id === visit?.id ? visitURL(visit, "payments") : "/app/appointments/" + row.link.id}
          state={{ recordReturnTo: origin }}>
          {t("dental.page.formVisit", { id: row.link.id })}<ArrowUpRight size={17} aria-hidden />
        </Link>}
      {amounts && row.source === "manual" && <div className="pv-native flex flex-wrap gap-2">
        <PaymentDocumentButton payment={row} />
        <NativePdfButton icon load={signal => paymentsApi.document(client.business, row.id, language, signal)} />
      </div>}
    </Sheet>}
  </Block>;
}

export default function PatientPayments() {
  const { t } = useI18n();
  const { client, zone, selected, book } = usePatientPage();
  const visit = selected.visit;
  const current = visit && !visit.is_archived && visit.status !== "cancelled" && visit.status !== "no_show" ? visit : undefined;
  const { user } = useAuth();
  const amounts = canViewFinanceAmounts(user, client.business);
  return <div className="split">
    <Journal />
    <div className="stack account-summary">
      <Balance client={client} visit={current} pay={amounts && current && book ? () => book(current, "payment") : undefined}>
        <Link className="act icon pv-journal-link" data-testid="client-payments-open"
          title={t("dental.page.paymentSource")} aria-label={t("dental.page.paymentSource")} to={"/app/payments?client=" + client.id}>
          <ArrowUpRight size={16} aria-hidden />
        </Link>
      </Balance>
      {current && amounts && <PaymentDetails visit={current} zone={zone} />}
    </div>
  </div>;
}
