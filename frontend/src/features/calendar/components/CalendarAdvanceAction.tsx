import { useState } from "react";
import { useActionFeedback } from "../../../components/actions/useActionFeedback";
import { Button } from "../../../components/ui/Button";
import { useI18n } from "../../../lib/i18n";
import type { Business } from "../../../types";
import { PaymentForm } from "../../payments/PaymentForm";

export function CalendarAdvanceAction({ business, branches }: { business: Business; branches: { id: number; name: string }[] }) {
  const { t } = useI18n();
  const { notifySuccess } = useActionFeedback();
  const [open, setOpen] = useState(false);

  return <>
    <Button variant="secondary" className="min-h-10" onClick={() => setOpen(true)}>
      {t("financePilot.acceptAdvance")}
    </Button>
    {open && <PaymentForm businessId={business.id} currency={business.currency} canLinkDeal={false} canLinkAppointment={false}
      advance={{ branches: branches.map(({ id, name }) => ({ id, label: name })) }} onClose={() => setOpen(false)}
      onSaved={() => { setOpen(false); notifySuccess(t("financePilot.advanceSaved")); }} />}
  </>;
}
