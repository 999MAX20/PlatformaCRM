import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

import { Button } from "../ui/Button";
import { Dialog } from "../ui/Overlay";
import { Textarea } from "../ui/Textarea";
import { useI18n } from "../../lib/i18n";
import { buttonVariantForActionTone, type ActionTone } from "../ui/actionTone";

type ActionConfirmOptions = {
  signal?: AbortSignal;
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  focusCancel?: boolean;
  tone?: ActionTone;
  reason?: {
    label: string;
    placeholder?: string;
    required?: boolean;
    minLength?: number;
  };
};

type ActionConfirmResult = {
  confirmed: boolean;
  reason?: string;
};

type PendingConfirm = ActionConfirmOptions & {
  resolve: (result: ActionConfirmResult) => void;
  cleanup: () => void;
};

const ActionConfirmContext = createContext<((options: ActionConfirmOptions) => Promise<ActionConfirmResult>) | null>(null);

export function ActionConfirmProvider({ children }: { children: React.ReactNode }) {
  const { t } = useI18n();
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  const [reason, setReason] = useState("");
  const current = useRef<PendingConfirm | null>(null);
  useEffect(() => () => {
    current.current?.cleanup();
    current.current?.resolve({ confirmed: false });
    current.current = null;
  }, []);

  const confirm = useCallback((options: ActionConfirmOptions) => {
    if (current.current || options.signal?.aborted) return Promise.resolve({ confirmed: false });
    setReason("");
    return new Promise<ActionConfirmResult>((resolve) => {
      const cancel = () => {
        if (current.current !== request) return;
        request.cleanup();
        current.current = null;
        setPending(null);
        resolve({ confirmed: false });
      };
      const request: PendingConfirm = { ...options, resolve, cleanup: () => options.signal?.removeEventListener("abort", cancel) };
      current.current = request;
      options.signal?.addEventListener("abort", cancel, { once: true });
      setPending(request);
    });
  }, []);

  const close = useCallback(
    (result: ActionConfirmResult) => {
      current.current?.cleanup();
      current.current?.resolve(result);
      current.current = null;
      setPending(null);
      setReason("");
    },
    [],
  );

  const value = useMemo(() => confirm, [confirm]);
  const trimmedReason = reason.trim();
  const minLength = pending?.reason?.minLength ?? 3;
  const isReasonInvalid = Boolean(pending?.reason?.required && trimmedReason.length < minLength);

  return (
    <ActionConfirmContext.Provider value={value}>
      {children}
      {pending ? (
        <Dialog testId="action-confirm" title={pending.title} open={Boolean(pending)} onClose={() => close({ confirmed: false })} size="sm" bodyClassName="space-y-4"
          className="[&>header]:h-auto [&>header]:min-h-16 [&>header]:py-3 [&>header>h2]:whitespace-normal">
          {pending.description ? <p className="text-sm leading-6 text-platforma-subtle">{pending.description}</p> : null}
          {pending.reason ? (
            <Textarea
              label={pending.reason.label}
              placeholder={pending.reason.placeholder}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              autoFocus
            />
          ) : null}
          {isReasonInvalid ? <p className="text-xs font-semibold text-platforma-danger">{t("actions.reasonRequired", { count: minLength })}</p> : null}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button data-testid="action-confirm-cancel" type="button"
              data-dialog-autofocus={pending.reason ? undefined : pending.focusCancel} variant="secondary" onClick={() => close({ confirmed: false })}>
              {pending.cancelLabel || t("common.cancel")}
            </Button>
            <Button
              data-testid="action-confirm-accept"
              type="button"
              variant={buttonVariantForActionTone(pending.tone || "brand")}
              disabled={isReasonInvalid}
              onClick={() => close({ confirmed: true, reason: trimmedReason })}
            >
              {pending.confirmLabel || t("actions.confirm")}
            </Button>
          </div>
        </Dialog>
      ) : null}
    </ActionConfirmContext.Provider>
  );
}

export function useActionConfirm() {
  const context = useContext(ActionConfirmContext);
  if (!context) {
    throw new Error("useActionConfirm must be used within ActionConfirmProvider");
  }
  return context;
}
