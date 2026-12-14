import { ChevronRight, Wallet } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { analyticsApi } from "../../../api/analytics";
import { branchesApi } from "../../../api/branches";
import { paymentsApi, type Payment, type PaymentOption } from "../../../api/payments";
import { Button } from "../../../components/ui/Button";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { useActiveBusiness } from "../../../hooks/useBusiness";
import { isManualDentalFinance } from "../../../lib/financePilot";
import { formatDate, formatDateTime, todayInTimeZone } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import { canPracticePayment, canViewFinanceAmounts, hasPermission } from "../../../lib/permissions";
import { useAuth } from "../../auth/AuthProvider";
import { CalendarAdvanceAction } from "./CalendarAdvanceAction";
import { CalendarDebtAction } from "./CalendarDebtAction";
import { formatBookingMoney, useBookingReadFocus } from "./BookingPaymentSummary";
import { NativePdfButton } from "../../medical/documents/NativePdfButton";

type Scope = { business: number; user: number; client: number; zone: string };

function useAccountBalance(scope: Scope | undefined, kind: "advances" | "receivables", visit?: number) {
  const { t, language } = useI18n();
  const filters = scope && { client: String(scope.client), as_of: todayInTimeZone(scope.zone) };
  const report = useQuery({
    queryKey: ["finance-balance", kind, scope?.user, scope?.business, filters],
    queryFn: ({ signal }) => analyticsApi.balances(scope!.business, kind, filters!, signal),
    enabled: !!scope, retry: false, gcTime: 0,
  });
  const rows = scope && report.data?.state === "ready" && !report.error && !report.isFetching
    ? report.data.rows.filter(row => row.client === scope.client && (kind === "advances" || row.id !== visit)) : undefined;
  const currency = report.data?.currency;
  const known = rows && rows.every(row => row.balance !== null && !row.issue && Number.isFinite(Number(row.balance)));
  const focus = useBookingReadFocus<HTMLDivElement>(report.isSuccess && !report.isFetching);
  const summary = <div ref={focus.target} tabIndex={-1}>
    <dt>{t(kind === "advances" ? "booking.availableAdvance" : "booking.debt")}</dt>
    <dd>{known ? formatBookingMoney(rows.reduce((sum, row) => sum + Math.round(Number(row.balance) * 100), 0) / 100,
      currency, language) : "—"}</dd>
    {report.error && <Button type="button" size="sm" variant="ghost" disabled={report.isFetching}
      onClick={() => void focus.retry(() => report.refetch())}>{t("common.retry")}</Button>}
  </div>;
  return { summary, currency, known, loading: report.isFetching, rows: known ? rows.filter(row => Number(row.balance) > 0) : [] };
}

export function BookingAccount({ businessId, client, visit, onChoose, allowPost, openLedger }: {
  businessId: number; client?: PaymentOption; visit?: number; allowPost?: boolean; openLedger?: () => void; onChoose?: () => void;
}) {
  const { t, language } = useI18n();
  const { business } = useActiveBusiness();
  const { user } = useAuth();
  const same = business?.id === businessId;
  const manual = same && isManualDentalFinance(business);
  const amounts = canViewFinanceAmounts(user, businessId);
  const post = Boolean(allowPost && visit && manual && amounts && canPracticePayment(user, businessId) && hasPermission(user, businessId, "appointments"));
  const branches = useQuery({
    queryKey: ["branches", "dental-calendar", businessId, user?.id],
    queryFn: () => branchesApi.listAll({ business: businessId }), enabled: post, retry: false,
  });
  const scope = same && user && client && manual && amounts && hasPermission(user, businessId, "analytics")
    ? { business: businessId, user: user.id, client: client.id, zone: business.timezone } : undefined;
  const debt = useAccountBalance(scope, "receivables", visit);
  const advance = useAccountBalance(scope, "advances");
  const debtNotice = useId();
  const debtUnavailable = !!scope && !debt.rows.length;
  return <section data-testid="booking-account">
    <div className="flex flex-wrap items-center justify-between gap-1">
      <h3>{t("medical.booking.surface.account")}</h3>
      {openLedger && client && same && hasPermission(user, businessId, "payments") && hasPermission(user, businessId, "clients") &&
        <button type="button" className="platforma-focus-ring bk-ledger" onClick={openLedger}>
          {t("booking.accountLedger")} <ChevronRight size={16} aria-hidden />
        </button>}
    </div>
    {client ? <>
      <small>{client.label} · № {client.id}</small>
      {scope && <dl className="bk-stats">
        {debt.summary}
        {advance.summary}
      </dl>}
      {visit == null && scope && <small>{t("booking.accountAfterSave")}</small>}
      {post && debtUnavailable && <div className="bk-line" role="status" id={debtNotice}>
        <Wallet size={16} aria-hidden />
        <div className="flex-1"><strong>{t(debt.loading ? "booking.balanceLoading" : debt.known ? "booking.noDebt" : "booking.balanceUnknown")}</strong>
          {debt.known && <small>{t("booking.accessibleVisits")}</small>}
        </div>
      </div>}
      {scope && hasPermission(user, businessId, "appointments") && debt.rows.map(row =>
        <div className="bk-line" key={row.id}>
          <Wallet size={16} aria-hidden />
          <div className="flex-1"><strong>{t("booking.visitDebt", { id: row.id })}</strong>
            <small>{formatDate(row.source_date, "UTC", language)}</small>
          </div>
          <span>{formatBookingMoney(Number(row.balance), debt.currency, language)}</span>
        </div>)}
      {post && visit != null && user && same && <div className="flex flex-wrap justify-end gap-1.5">
        <CalendarDebtAction key={`debt-${client.id}`} business={business} userId={user.id} client={client} excludeVisit={visit}
          branchForVisit={id => {
            const branchId = debt.rows.find(row => row.id === id)?.branch;
            return branchId != null && !branches.error ? branches.data?.find(branch => branch.id === branchId)?.name : undefined;
          }}
          unavailable={debtUnavailable ? debtNotice : undefined} />
        {!branches.error && !!branches.data?.length && <CalendarAdvanceAction key={`advance-${client.id}`} business={business} client={client} branches={branches.data} />}
        {branches.error && <ErrorState inFlow error={branches.error} onReadRetry={() => branches.refetch()} />}
      </div>}
    </> : <>
      <p className="bk-empty">{t("medical.booking.surface.noAccount")}</p>
      {onChoose && <Button variant="secondary" onClick={onChoose}>{t("medical.booking.surface.pick")}</Button>}
    </>}
  </section>;
}

export function BookingPaymentRow({ row, zone, refund, canPrint }: {
  row: Payment; zone: string; refund?: (row: Payment) => void; canPrint: boolean;
}) {
  const { t, language } = useI18n();
  return <div className="bk-line">
    <div className="min-w-0 flex-1 break-words">
      <strong>{t(row.kind === "refund" ? "payments.refundKind" : row.advance_branch ? "booking.advance" : "payments.receipt")}
        {" / "}{formatBookingMoney(row.amount, row.currency, language)}</strong>
      <small>{[row.link?.kind === "appointment" && "№ " + row.link.id, t(`payments.method.${row.method}`),
        formatDateTime(row.occurred_at, zone, false, language), row.actor_name].filter(Boolean).join(" / ")}</small>
    </div>
    {canPrint && row.source === "manual" && <NativePdfButton icon load={signal => paymentsApi.document(row.business, row.id, language, signal)} />}
    {refund && row.can_refund && <Button type="button" variant="secondary" onClick={() => refund(row)}>{t("payments.refund")}</Button>}
  </div>;
}

export function PatientLedger({ scope, refund }: { scope: Scope; refund?: (row: Payment) => void }) {
  const { t } = useI18n();
  const { user } = useAuth();
  const canPrint = canViewFinanceAmounts(user, scope.business) && hasPermission(user, scope.business, "payments");
  const [page, setPage] = useState(1);
  const query = useQuery({
    queryKey: ["client-payments", "booking-history", scope.business, scope.user, scope.client, page],
    queryFn: ({ signal }) => paymentsApi.list({ business: scope.business, client: scope.client, page, q: "", kind: "" }, signal),
    gcTime: 0, retry: false,
  });
  const focus = useBookingReadFocus<HTMLDivElement>(query.isSuccess);
  if (query.error) return <ErrorState inFlow error={query.error} onReadRetry={() => focus.retry(() => query.refetch())} />;
  if (!query.data) return <LoadingState />;
  const rows = query.data.results.filter(row => row.client === scope.client && row.business === scope.business);
  return <div ref={focus.target} tabIndex={-1}>
    {!rows.length && <p className="bk-empty">{t("payments.empty")}</p>}
    {rows.map(row => <BookingPaymentRow key={row.id} row={row} zone={scope.zone} refund={refund} canPrint={canPrint} />)}
    {(query.data.previous || query.data.next) && <div className="flex gap-2">
      <Button variant="secondary" disabled={!query.data.previous} onClick={() => setPage(page - 1)}>{t("pagination.previous")}</Button>
      <Button variant="secondary" disabled={!query.data.next} onClick={() => setPage(page + 1)}>{t("pagination.next")}</Button>
    </div>}
  </div>;
}
