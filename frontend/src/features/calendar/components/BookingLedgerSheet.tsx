import { ArrowUpRight } from "lucide-react";
import type { PaymentOption } from "../../../api/payments";
import { Button } from "../../../components/ui/Button";
import { Modal } from "../../../components/ui/Modal";
import { useI18n } from "../../../lib/i18n";
import { BookingAccount, PatientLedger } from "./BookingAccount";

interface BookingLedgerSheetProps {
  businessId: number;
  userId: number;
  timezone: string;
  client: PaymentOption;
  visit?: number;
  onClose: () => void;
  onJournal?: () => void;
}

// A read-only view over the same account and ledger as the payment tab.
// Drafts must keep their local fields and never become payment targets.
export function BookingLedgerSheet({ businessId, userId, timezone, client, visit, onClose, onJournal }: BookingLedgerSheetProps) {
  const { t } = useI18n();
  return <Modal open size="md" testId="booking-ledger-sheet" title={t("booking.accountLedger")}
    fitVisualViewport closeOnBackdrop={false} onClose={onClose} backdropClassName="p-3"
    className="booking-reason-sheet booking-ledger-sheet"
    footer={<div className="flex flex-wrap items-center justify-between gap-2">
      {onJournal
        ? <Button variant="ghost" type="button" onClick={onJournal}>{t("dental.page.paymentSource")}</Button>
        : <a className="entity-text-link platforma-focus-ring inline-flex min-h-11 items-center gap-1"
          href={`/app/payments?client=${client.id}`} target="_blank" rel="noopener noreferrer">
          {t("dental.page.paymentSource")}<ArrowUpRight aria-hidden size={15} />
        </a>}
      <Button variant="secondary" type="button" onClick={onClose}>{t("common.close")}</Button>
    </div>}>
    <div className="bk-payments">
      <BookingAccount businessId={businessId} client={client} visit={visit} />
      <section className="bk-payment-history">
        <h3>{t("booking.history")}</h3>
        <PatientLedger scope={{ business: businessId, user: userId, client: client.id, zone: timezone }} />
      </section>
    </div>
  </Modal>;
}
