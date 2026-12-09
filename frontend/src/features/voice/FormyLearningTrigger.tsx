import { CircleHelp } from "lucide-react";
import { useState } from "react";
import { useLocation } from "react-router";
import { routeMetadata } from "../../app/routeMetadata";
import { Button } from "../../components/ui/Button";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { useI18n } from "../../lib/i18n";
import { canPracticePayment } from "../../lib/permissions";
import { useAuth } from "../auth/AuthProvider";
import { PaymentTraining } from "./PaymentTraining";

export function FormyLearningTrigger() {
  const { user } = useAuth();
  const { business } = useActiveBusiness();
  const location = useLocation();
  if (!user || !business) return null;
  const enabled = location.pathname === routeMetadata.payments.path && canPracticePayment(user, business.id);
  return <LearningEntry key={`${location.key}:${business.id}:${user.id}:${enabled}`} enabled={enabled} />;
}

function LearningEntry({ enabled }: { enabled: boolean }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const label = t(enabled ? "voice.learn.payment.title" : "voice.learn.title");

  return <>
    <Button type="button" variant="ghost" size="icon" disabled={!enabled}
      className="h-11 w-11 min-h-11 min-w-11 shrink-0 rounded-control px-0"
      title={label} aria-label={label} aria-haspopup={enabled ? "dialog" : undefined}
      data-testid={enabled ? "payment-training-trigger" : undefined} onClick={() => setOpen(true)}>
      <CircleHelp size={20} aria-hidden="true" />
    </Button>
    {enabled && open && <PaymentTraining onClose={() => setOpen(false)} />}
  </>;
}
