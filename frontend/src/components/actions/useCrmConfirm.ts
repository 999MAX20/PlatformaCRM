import { useCallback, useEffect, useRef } from "react";
import { useI18n } from "../../lib/i18n";
import { useActionConfirm } from "./ActionConfirmProvider";

/** A dismissed or unmounted form never receives permission to discard its draft. */
export function useCrmConfirm() {
  const confirm = useActionConfirm();
  const { t } = useI18n();
  const lifetime = useRef(0);
  const pending = useRef<Promise<boolean> | null>(null);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => { lifetime.current++; controller.current?.abort(); }, []);
  return useCallback((message: string) => {
    if (pending.current) return pending.current;
    const generation = lifetime.current;
    const discard = message === t("medical.clinical.discard");
    controller.current = new AbortController();
    const result = confirm({
      signal: controller.current.signal,
      title: discard ? t("actions.discardTitle") : message,
      description: discard ? t("actions.discardDescription") : undefined,
      confirmLabel: discard ? t("actions.discardChanges") : t("actions.confirm"),
      cancelLabel: t("medical.clinical.continueEditing"),
      tone: "brand",
    }).then(({ confirmed }) => confirmed && lifetime.current === generation)
      .finally(() => { if (pending.current === result) pending.current = null; });
    pending.current = result;
    return result;
  }, [confirm, t]);
}
