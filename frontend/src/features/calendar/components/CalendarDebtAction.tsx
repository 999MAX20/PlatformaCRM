import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { paymentsApi, type PaymentOption } from "../../../api/payments";
import { VisitIdentity } from "../../../components/forms/BookingVisit";
import { Button } from "../../../components/ui/Button";
import { Modal } from "../../../components/ui/Modal";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { formatDateTime } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import type { Business } from "../../../types";
import { PaymentEntityPicker } from "../../payments/PaymentEntityPicker";
import { PaymentForm } from "../../payments/PaymentForm";
import { formatBookingMoney } from "./BookingPaymentSummary";

type VisitBranch = (visitId: number) => string | undefined;

export function CalendarDebtAction({ business, userId, client, excludeVisit, unavailable, branchForVisit }: {
  client: PaymentOption; excludeVisit: number; business: Business; userId: number; unavailable?: string;
  branchForVisit?: VisitBranch;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return <>
    <Button data-focus-return-id="calendar-pay-debt" variant="secondary" className="min-h-10"
      disabled={!!unavailable} aria-describedby={unavailable} onClick={() => setOpen(true)}>
      {t("financePilot.payDebt")}
    </Button>
    {open && <CalendarDebtDialog fixedClient={client} excludeVisit={excludeVisit} business={business}
      branchForVisit={branchForVisit} userId={userId} onClose={() => setOpen(false)} />}
  </>;
}

function CalendarDebtDialog({ business, userId, onClose, fixedClient, excludeVisit, branchForVisit }: {
  fixedClient: PaymentOption; excludeVisit: number; business: Business; userId: number; onClose: () => void;
  branchForVisit?: VisitBranch;
}) {
  const { t, language } = useI18n();
  const client = fixedClient;
  const [visit, setVisit] = useState<PaymentOption | null>(null);
  const [reviewedDebt, setReviewedDebt] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const debt = useQuery({
    queryKey: ["calendar-visit-debt", business.id, userId, client?.id, visit?.id],
    queryFn: ({ signal }) => paymentsApi.visitDebt({ business: business.id, appointment: visit!.id }, signal),
    enabled: visit !== null,
    gcTime: 0,
    retry: false,
  });
  const remaining = debt.isFetching || debt.error ? undefined : debt.data?.remaining;
  // The old visit can belong to a different branch than the one open in the calendar.
  const branchName = visit && branchForVisit?.(visit.id);

  if (client && visit && reviewedDebt !== null) {
    const visitNumber = `№ ${visit.id}`;
    const visitLabel = [visit.label === visitNumber ? visitNumber : `${visit.label} · ${visitNumber}`,
      visit.occurred_at && formatDateTime(visit.occurred_at, business.timezone, false, language)].filter(Boolean).join(" · ");
    return <PaymentForm booking businessId={business.id} currency={business.currency} initialClient={client}
      fixedAppointment={{ ...visit, label: visitLabel, branchName }} initialAmount={reviewedDebt}
      canLinkDeal={false} canLinkAppointment={false} onClose={() => setReviewedDebt(null)}
      debtRepayment={{ remaining: reviewedDebt, onRefresh: () => {
        setReviewedDebt(null);
        void debt.refetch();
      } }} onSaved={() => {
        setReviewedDebt(null);
        setSaved(true);
        void debt.refetch();
      }} />;
  }

  return <Modal open title={t("financePilot.payDebt")} onClose={onClose} size="md" closeOnBackdrop={false}
    focusReturnId="calendar-pay-debt" testId="calendar-debt-dialog" fitVisualViewport
    className="bk-payment-editor" bodyClassName="bk-payment-body">
    <div className="space-y-4">
      <div className="bk-payment-person"><VisitIdentity name={client.label} cardId={client.id} /></div>
      {client && <PaymentEntityPicker key={client.id} businessId={business.id} clientId={client.id}
        kind="appointment" excludeId={excludeVisit} value={visit} showSelectedId completedOnly onChange={value => { setVisit(value); setSaved(false); }} />}
      {branchName && <small>{branchName}</small>}
      {saved && <p role="status" className="text-sm font-medium">{t("financePilot.debtSaved")}</p>}
      {visit && (debt.isFetching ? <LoadingState /> : debt.error ? <ErrorState inFlow error={debt.error}
        onReadRetry={() => debt.refetch()} /> : remaining === null ? <p role="status">{t("financePilot.debtUnknown")}</p>
        : remaining !== undefined && <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 break-words" role="status">{t("financePilot.debtBefore")} <strong className="tabular-nums">{formatBookingMoney(remaining, business.currency, language)}</strong></p>
          {Number(remaining) > 0 && <Button onClick={() => { setSaved(false); setReviewedDebt(remaining); }}>
            {t("financePilot.accept")}
          </Button>}
        </div>)}
    </div>
  </Modal>;
}
