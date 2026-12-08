import { CheckCheck, CheckCircle2, RefreshCw } from "lucide-react";

import type { InboxMessage } from "../../../api/inbox";
import { Button } from "../../../components/ui/Button";
import type { Translate } from "../conversationTypes";

export function getDeliveryStatus(message: InboxMessage): "sent" | "read" | null {
  if (message.read_at) return "read";
  return message.status === "sent" ? "sent" : null;
}

export function MessageDeliveryDetails({
  message,
  canRetry,
  retryPending,
  onRetry,
  t,
}: {
  message: InboxMessage;
  canRetry: boolean;
  retryPending: boolean;
  onRetry: () => void;
  t: Translate;
}) {
  const status = getDeliveryStatus(message);
  if (!status && (message.status !== "failed" || !canRetry)) return null;

  return (
    <section data-testid="message-delivery-details" className="ml-auto mt-1 max-w-[78%] px-1 text-right">
      {status ? (
        <span className="inline-flex items-center gap-1 text-xs text-platforma-muted" role="status">
          {status === "read" ? <CheckCheck aria-hidden="true" size={14} /> : <CheckCircle2 aria-hidden="true" size={14} />}
          {t(status === "read" ? "conversations.deliveryYCloudRead" : "conversations.deliveryYCloudSent")}
        </span>
      ) : (
        <Button type="button" data-testid="message-delivery-retry" className="min-h-11 px-2 text-xs lg:min-h-9"
          size="sm" variant="ghost" onClick={onRetry} isLoading={retryPending}>
          <RefreshCw size={14} /> {t("conversations.retryDelivery")}
        </Button>
      )}
    </section>
  );
}
