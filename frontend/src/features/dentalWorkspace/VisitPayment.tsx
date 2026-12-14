import { useQuery } from "@tanstack/react-query";
import { useVisitLabels } from "./visitContext";
import { Wallet } from "lucide-react";
import { paymentsApi } from "../../api/payments";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { isManualDentalFinance } from "../../lib/financePilot";
import { useI18n } from "../../lib/i18n";
import { canViewFinanceAmounts, hasPermission } from "../../lib/permissions";
import type { Appointment } from "../../types";
import { useAuth } from "../auth/AuthProvider";
import { calendarAppointmentPaymentQuery, netAppointmentPayment } from "../calendar/components/calendarAppointmentPaymentQuery";
import { formatBookingMoney } from "../calendar/components/BookingPaymentSummary";
import { Block, Head, LinkBtn, Row } from "./elements";

function useVisitBalance(visit: Appointment) {
  const { t, language } = useI18n();
  const { business } = useActiveBusiness();
  const { user } = useAuth();
  const allowed = !!(user && visit.client && business?.id === visit.business && hasPermission(user, visit.business, "clients")
    && hasPermission(user, visit.business, "payments"));
  const amounts = !!(allowed && business && isManualDentalFinance(business) && canViewFinanceAmounts(user, visit.business));
  const canCalculate = amounts && !visit.visit_plan && visit.status === "completed";
  const journal = useQuery({
    ...calendarAppointmentPaymentQuery(visit, visit.client ?? 0, user?.id ?? 0),
    enabled: amounts && !visit.visit_plan, gcTime: 0,
  });
  const query = useQuery({
    queryKey: ["visit-calculation", visit.business, visit.id, user?.id],
    enabled: canCalculate, gcTime: 0, retry: false,
    queryFn: ({ signal }) => paymentsApi.visitCalculation({ business: visit.business, appointment: visit.id }, signal),
  });
  const d = (key: string) => t(`dental.page.${key}`);
  const calculating = canCalculate && query.isFetching;
  const loading = amounts && !visit.visit_plan && (journal.isFetching || calculating);
  const data = canCalculate && !query.error && !query.isFetching ? query.data : undefined;
  const totals = amounts && !visit.visit_plan && !journal.error && !journal.isFetching ? journal.data?.totals : undefined;
  const agreed = data?.state === "confirmed" || data?.state === "booked" ? data : undefined;
  const currency = agreed?.currency || business?.currency;
  const ready = !!totals && (!canCalculate || !!data);
  const compatible = totals && totals.length <= 1 && totals.every(row => row.currency === currency);
  const format = (value: string | number | null | undefined) => value == null || !currency || !Number.isFinite(Number(value))
    ? undefined : formatBookingMoney(value, currency, language);
  // Use the same server totals as the booking dialog. A partial journal is not a balance.
  const fallback = ready && compatible && (!data || data.state === "unavailable");
  const net = fallback ? totals[0] ? netAppointmentPayment(totals[0]) : 0 : null;
  const price = agreed ? agreed.total : fallback ? visit.booked_price : null;
  const delta = price != null && net != null ? Math.round(Number(price) * 100) - net : null;
  const remaining = agreed ? agreed.remaining : delta == null ? null : Math.max(0, delta) / 100;
  const overpaid = agreed ? agreed.overpaid : delta == null ? null : Math.max(0, -delta) / 100;
  const paid = agreed ? agreed.paid : net === null ? null : net / 100;
  const notice = !amounts ? undefined : visit.visit_plan ? d("planHasPrice") :
    loading ? t("common.loadingData") : !ready ? d("unavailable") :
    data?.state === "pending" ? d("calculationPending") : !agreed && !compatible ? d("differentCurrencies") :
    price == null ? d("noCharge") : null;
  const label = notice || (remaining != null && Number(remaining) > 0 ? d("charge") + " " + format(remaining) :
    Number(remaining) === 0 && remaining !== null && Number(paid) > 0 ? d("paid") : d("payment"));
  const retry = !loading && amounts && !visit.visit_plan && (journal.error || canCalculate && query.error) ? () => {
    if (journal.error) void journal.refetch();
    if (canCalculate && query.error) void query.refetch();
  } : undefined;
  const lines = ready && !loading && amounts && !visit.visit_plan && (agreed || fallback) ? [
    [d(data?.state === "confirmed" ? "agreed" : "priceAtBooking"), format(price)],
    [d("received"), format(paid)],
    Number(overpaid) > 0 ? [d("overpaid"), format(overpaid)] : [d("visitLeft"), format(remaining)],
  ] : [];
  return { allowed, amounts, label, notice, retry, lines };
}

export function PaymentDetails({ visit, zone }: { visit: Appointment; zone: string }) {
  const { t } = useI18n();
  const { label, reason } = useVisitLabels(zone);
  const { amounts, lines, notice, retry } = useVisitBalance(visit);
  if (!amounts) return null;
  return <Block>
    <Head title={t("dental.page.formVisit", { id: visit.id })} desc={[label(visit), visit.branch_name].filter(Boolean).join(" / ")} />
    <p>{visit.service_name || reason(visit)}</p>
    {notice && <p role="status" className="hint pad-y">{notice}</p>}
    {lines.length > 0 && <dl className="pairs">{lines.map(([label, amount]) => <div key={label}>
      <dt>{label}</dt><dd>{amount ?? t("dental.page.notKnown")}</dd></div>)}</dl>}
    {retry && <LinkBtn onClick={retry}>{t("common.retry")}</LinkBtn>}
  </Block>;
}

export function VisitPayment({ visit, open }: { visit: Appointment; open: () => void }) {
  const { t } = useI18n();
  const { label, retry, allowed } = useVisitBalance(visit);
  if (!allowed) return null;
  return <Block className="visit-cash">
    <Head title={t("dental.page.paymentVisit")} />
    <Row label={label} detail={t("dental.page.record", { id: visit.id })} icon={Wallet} onClick={open} />
    {retry && <LinkBtn onClick={retry}>{t("common.retry")}</LinkBtn>}
  </Block>;
}
