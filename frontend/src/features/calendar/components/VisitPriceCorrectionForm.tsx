import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { normalizeAppError } from "../../../api/appError";
import type { paymentsApi, VisitCalculation, VisitPriceCorrection } from "../../../api/payments";
import { Button } from "../../../components/ui/Button";
import { Input } from "../../../components/ui/Input";
import { ErrorState } from "../../../components/ui/StateViews";
import { Textarea } from "../../../components/ui/Textarea";
import { formatMoney } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import { paymentSubmissionId } from "../../payments/paymentSubmissionId";

type Attempt = { payload: VisitPriceCorrection; key: string };
type Confirmed = Extract<VisitCalculation, { state: "confirmed" }>;

function minorUnits(raw: string) {
  const match = /^(\d{1,12})(?:[.,](\d{1,2}))?$/.exec(raw.trim());
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] || "").padEnd(2, "0"));
}

export function VisitPriceCorrectionForm({ business, appointment, data, correctPrice, onConfirmed, onEditing }: {
  business: number; appointment: number; data: Confirmed; correctPrice: typeof paymentsApi.correctVisitPrice;
  onConfirmed: (result: Confirmed) => void; onEditing: (value: boolean) => void;
}) {
  const { t, language } = useI18n();
  const cache = useQueryClient();
  const [base, setBase] = useState<string>();
  const [price, setPrice] = useState("");
  const [reason, setReason] = useState("");
  const [approved, setApproved] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [stale, setStale] = useState(false);
  const attempt = useRef<Attempt | null>(null);
  const submitting = useRef(false);
  const open = base !== undefined;
  const trigger = useRef<HTMLButtonElement>(null);
  const priceField = useRef<HTMLInputElement>(null);
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    if (open) priceField.current?.focus();
    else if (wasOpen.current) trigger.current?.focus();
    wasOpen.current = open;
  }, [open]);
  useEffect(() => {
    if (!open) return;
    onEditing(true);
    return () => onEditing(false);
  }, [open, onEditing]);

  const refresh = () => {
    for (const key of ["visit-calculation", "calendar-visit-debt", "finance-journal", "finance-overview", "finance-profit-loss"]) {
      void cache.invalidateQueries({ queryKey: key === "visit-calculation" ? [key, business, appointment] : [key, business] });
    }
    void cache.invalidateQueries({ predicate: ({ queryKey: key }) =>
      (key[0] === "finance-balance" && key[3] === business) || (key[0] === "analytics-accruals" && key[2] === business) });
  };
  const close = () => {
    setBase(undefined);
    setReason("");
    setPrice("");
    setApproved(false);
    setStale(false);
    setUncertain(false);
    attempt.current = null;
  };
  const mutation = useMutation({
    mutationFn: ({ payload, key }: Attempt) => correctPrice(payload, key),
    retry: false,
    onSuccess: result => {
      onConfirmed(result);
      close();
      // A replay returns the original response. Re-read the latest balance as well.
      refresh();
    },
    onError: error => {
      const { status, code } = normalizeAppError(error);
      const outdated = code === "invalid_transition";
      const unknown = !status || status >= 500 || status === 408 || (status === 409 && !outdated);
      setUncertain(unknown);
      setStale(outdated || status === 403 || status === 404);
      if (!unknown) {
        attempt.current = null;
        setApproved(false);
      }
    },
    onSettled: () => { submitting.current = false; },
  });
  if (!open) return <Button ref={trigger} type="button" variant="secondary" onClick={() => {
    mutation.reset();
    setBase(data.total);
  }}>{t("visitCorrection.open")}</Button>;

  const current = minorUnits(base);
  const next = minorUnits(price);
  const valid = current !== null && next !== null && next < current;
  const changed = stale || base !== data.total;
  const frozen = changed || uncertain || mutation.isPending;
  const ready = uncertain || (!changed && valid && !!reason.trim() && reason.length <= 500 && approved);
  const money = (value: number) => formatMoney(value / 100, data.currency, language);
  return <form className="space-y-3" onSubmit={event => {
    event.preventDefault();
    if (!ready || submitting.current) return;
    if (!attempt.current) {
      if (uncertain || !valid) return;
      attempt.current = { key: paymentSubmissionId(), payload: {
        business, appointment, source_version: data.source_version, expected_total: base,
        new_total: (next / 100).toFixed(2), reason: reason.trim(),
      } };
    }
    submitting.current = true;
    mutation.mutate(attempt.current);
  }}>
    <Input ref={priceField} label={t("visitCorrection.price")} inputMode="decimal" required disabled={frozen}
      value={price} error={price && !valid ? t("visitCorrection.invalid") : undefined}
      onChange={e => { setPrice(e.target.value); setApproved(false); }} />
    {valid && <p className="text-sm" aria-live="polite">{t("visitCorrection.summary", {
      before: money(current), after: money(next), difference: money(current - next),
    })}</p>}
    <Textarea label={t("visitCorrection.reason")} required maxLength={500} disabled={frozen}
      value={reason} onChange={e => { setReason(e.target.value); setApproved(false); }} />
    <label className="flex min-h-11 items-center gap-2 text-sm">
      <input type="checkbox" className="platforma-focus-ring h-5 w-5 shrink-0 accent-brand-600"
        checked={approved} disabled={frozen || !valid || !reason.trim()} onChange={e => setApproved(e.target.checked)} />
      {t("visitCorrection.approve")}
    </label>
    {uncertain ? <p role="alert" className="text-sm">{t("visitCorrection.uncertain")}</p>
      : changed ? <p role="alert" className="text-sm">{t("visitCorrection.reload")}</p>
      : mutation.error && <ErrorState inFlow error={mutation.error} />}
    <div className="flex flex-wrap justify-end gap-2">
      <Button type="button" variant="secondary" disabled={mutation.isPending} onClick={() => {
        if (changed || uncertain) refresh();
        close();
      }}>{changed || uncertain ? t("visitCorrection.refresh") : t("common.cancel")}</Button>
      <Button type="submit" isLoading={mutation.isPending} disabled={!ready}>
        {uncertain ? t("common.retry") : t("visitCorrection.confirm")}
      </Button>
    </div>
  </form>;
}
