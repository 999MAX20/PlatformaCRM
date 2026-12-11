import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "../../../components/ui/Button";
import { Input } from "../../../components/ui/Input";
import { Textarea } from "../../../components/ui/Textarea";
import { ErrorState } from "../../../components/ui/StateViews";
import { useI18n } from "../../../lib/i18n";
import { formatMoney } from "../../../lib/format";
import { paymentsApi, type VisitCalculation } from "../../../api/payments";

type Pending = Extract<VisitCalculation, { state: "pending" }>;
type Confirmed = Extract<VisitCalculation, { state: "confirmed" | "booked" }>;

export function VisitCalculationPanel({ data, business, appointment, onConfirmed, onEditing }: {
  data: Pending | Confirmed; business: number; appointment: number;
  onConfirmed: (result: VisitCalculation) => void; onEditing: (value: boolean) => void;
}) {
  const { t, language } = useI18n();
  const [editing, setEditing] = useState(false);
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [consent, setConsent] = useState(false);
  const [reason, setReason] = useState("");
  const mutation = useMutation({
    mutationFn: () => {
      if (data.state !== "pending") throw new Error("Calculation is already confirmed");
      return paymentsApi.confirmVisitCalculation({ business, appointment, source_version: data.source_version, consent,
        ...(data.booking ? { reason: reason.trim() } : {}),
        amounts: data.lines.map(row => ({ procedure_id: row.procedure_id,
          amount: prices[row.procedure_id].trim().replace(",", ".") })) });
    },
    onSuccess: result => { changeEditing(false); onConfirmed(result); },
  });
  const amount = (value: string) => formatMoney(value, data.currency, language);
  const changeEditing = (value: boolean) => {
    setEditing(value);
    onEditing(value);
  };
  if (data.state !== "pending") return <section data-testid="visit-calculation" className="space-y-3">
    <h3 className="font-semibold">{t("visitCalculation.title")}</h3>
    <ul className="divide-y divide-platforma-border">{(data.state === "confirmed" ? data.lines :
      [{ procedure_id: data.source_version, name: data.service_name, amount: data.total }]).map(row =>
      <li className="flex flex-wrap justify-between gap-x-3 py-2" key={row.procedure_id}>
        <span className="min-w-0 break-words">{row.name}</span><strong>{amount(row.amount)}</strong>
      </li>)}</ul>
    <dl className="grid gap-2 rounded-card bg-surface-muted p-3 sm:grid-cols-3">
      <div><dt>{t("visitCalculation.total")}</dt><dd className="font-semibold">{amount(data.total)}</dd></div>
      {data.paid !== null && <div><dt>{t("calendar.card.paid")}</dt><dd className="font-semibold">{amount(data.paid)}</dd></div>}
      {data.applied_advance && Number(data.applied_advance) > 0 &&
        <div><dt>{t("financeBalances.advances.applied")}</dt><dd className="font-semibold">{amount(data.applied_advance)}</dd></div>}
      {data.remaining !== null && <div><dt>{t("planMoney.remaining")}</dt><dd className="font-semibold">{amount(data.remaining)}</dd></div>}
    </dl>
    {Number(data.overpaid) > 0 && <p className="text-sm">{t("visitCalculation.overpaid", { value: amount(data.overpaid!) })}</p>}
  </section>;

  const rawAmounts = data.lines.map(row => prices[row.procedure_id]?.trim().replace(",", ".") ?? "");
  // Integer minor units keep the form preview exact up to the backend's supported total.
  const totalInCents = rawAmounts.reduce((sum, value) => sum + Math.round(Number(value) * 100), 0);
  const validPrices = rawAmounts.length > 0 && rawAmounts.every(value => /^\d{1,12}(?:\.\d{1,2})?$/.test(value))
    && totalInCents <= 99_999_999_999_999;
  const valid = validPrices && (!data.booking || Boolean(reason.trim()));
  return <section data-testid="visit-calculation" className="space-y-3">
    <h3 className="font-semibold">{t("visitCalculation.title")}</h3>
    {data.booking && <div className="rounded-card bg-surface-muted p-3 text-sm">
      <p>{t("visitCalculation.bookedPrice")}</p>
      <p className="break-words font-semibold">{data.booking.name}, {data.booking.currency
        ? formatMoney(data.booking.price, data.booking.currency, language)
        : new Intl.NumberFormat(language, { maximumFractionDigits: 2 }).format(Number(data.booking.price))}</p>
      {data.booking.currency === null && <p className="mt-1 text-platforma-subtle">{t("visitCalculation.unknownBookingCurrency")}</p>}
    </div>}
    {!data.lines.length && <p className="text-sm text-platforma-subtle">{t("visitCalculation.noServices")}</p>}
    {data.lines.length > 0 && data.excluded > 0 &&
      <p className="text-sm text-platforma-subtle">{t("visitCalculation.excluded", { count: data.excluded })}</p>}
    {!editing && data.lines.length > 0 && <>
      <p className="text-sm text-platforma-subtle">{t("visitCalculation.pending")}</p>
      {data.can_confirm && <Button type="button" variant="secondary" onClick={() => changeEditing(true)}>
        {t("visitCalculation.open")}</Button>}
    </>}
    {editing && <form className="space-y-3" onSubmit={event => {
      event.preventDefault();
      if (valid && consent && !mutation.isPending) mutation.mutate();
    }}>
      {data.lines.map((row, index) => <div className="grid gap-1 sm:grid-cols-[minmax(0,1fr)_14rem] sm:items-end" key={row.procedure_id}>
        <p className="min-w-0 break-words text-sm">{index + 1}. {row.name}</p>
        <Input label={t("visitCalculation.price", { currency: data.currency })}
          inputMode="decimal" value={prices[row.procedure_id] ?? ""} disabled={mutation.isPending}
          onChange={event => setPrices({ ...prices, [row.procedure_id]: event.currentTarget.value })} />
      </div>)}
      {data.booking && <>
        {validPrices && <p className="text-sm" aria-live="polite">{t("visitCalculation.proposedTotal", {
          value: formatMoney(totalInCents / 100, data.currency, language),
        })}</p>}
        <Textarea label={t("visitCalculation.replacementReason")} value={reason} maxLength={500} required
          disabled={mutation.isPending} onChange={event => setReason(event.target.value)} />
      </>}
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input className="platforma-focus-ring h-5 w-5 shrink-0 accent-brand-600" type="checkbox" checked={consent}
          disabled={mutation.isPending} onChange={event => setConsent(event.currentTarget.checked)} />
        {t("visitCalculation.consent")}
      </label>
      {mutation.error && <ErrorState inFlow error={mutation.error} />}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" disabled={mutation.isPending} onClick={() => changeEditing(false)}>
          {t("common.cancel")}</Button>
        <Button type="submit" isLoading={mutation.isPending} disabled={!valid || !consent}>
          {t("visitCalculation.confirm")}</Button>
      </div>
    </form>}
  </section>;
}
