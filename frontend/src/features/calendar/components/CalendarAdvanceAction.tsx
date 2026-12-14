import type { PaymentOption } from "../../../api/payments";
import { useState } from "react";
import { Button } from "../../../components/ui/Button";
import { useI18n } from "../../../lib/i18n";
import type { Business } from "../../../types";
import { PaymentForm } from "../../payments/PaymentForm";

export function CalendarAdvanceAction({ business, branches, client }: { client: PaymentOption; business: Business; branches: { id: number; name: string }[] }) {
  const { t } = useI18n();
  const [saved, setSaved] = useState(false);
  const [open, setOpen] = useState(false);

  return <>
    <Button variant="secondary" className="min-h-10" onClick={() => { setSaved(false); setOpen(true); }}>
      {t("financePilot.acceptAdvance")}
    </Button>
    {saved && <small role="status" className="basis-full text-right">{t("financePilot.advanceSaved")}</small>}
    {open && <PaymentForm booking initialClient={client} businessId={business.id} currency={business.currency} canLinkDeal={false} canLinkAppointment={false}
      advance={{ branches: branches.map(({ id, name }) => ({ id, label: name })) }} onClose={() => setOpen(false)}
      onSaved={() => { setOpen(false); setSaved(true); }} />}
  </>;
}
