import { useMutation, useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { paymentsApi, type StandaloneAdvanceCommand } from "../../../api/payments";
import { Button } from "../../../components/ui/Button";
import { Input } from "../../../components/ui/Input";
import { Dialog } from "../../../components/ui/Overlay";
import { Select } from "../../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { formatDate, formatMoney } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";

export function StandaloneAdvanceDialog({ business, appointment, onClose, onSaved }: {
  business: number; appointment: number; onClose: () => void; onSaved: () => void;
}) {
  const { t, language } = useI18n();
  const scope = { business, appointment };
  const options = useQuery({ queryKey: ["standalone-advance", business, appointment],
    queryFn: ({ signal }) => paymentsApi.standaloneAdvanceOptions(scope, signal), staleTime: 0, retry: false });
  const [selected, select] = useState("");
  const [value, setValue] = useState("");
  const [basis, setBasis] = useState("");
  const identity = useRef({ payload: "", key: "" });
  const save = useMutation({
    mutationFn: (data: StandaloneAdvanceCommand) => {
      const payload = JSON.stringify(data);
      if (identity.current.payload !== payload) identity.current = { payload, key: crypto.randomUUID() };
      return paymentsApi.changeStandaloneAdvance(scope, data, identity.current.key);
    },
    onSuccess: onSaved,
  });
  const money = (value: string) => formatMoney(value, "KZT", language);
  const receipt = options.data?.receipts.find(row => "receipt:" + row.id === selected);
  const reversal = options.data?.reversible.find(row => "allocation:" + row.id === selected);
  const remaining = options.data?.remaining;
  const amount = value.trim().replace(",", ".");
  const valid = Boolean(basis.trim()) && (Boolean(reversal) || Boolean(receipt && remaining &&
    /^\d{1,12}(?:\.\d{1,2})?$/.test(amount) && Number(amount) > 0 &&
    Number(amount) <= Math.min(Number(receipt.available), Number(remaining))));
  return <Dialog open onClose={save.isPending ? () => {} : onClose} title={t("standaloneAdvance.title")}>
    {options.isPending ? <LoadingState /> : options.isError ?
      <ErrorState inFlow error={options.error} onReadRetry={() => options.refetch()} /> :
      !options.data.receipts.length && !options.data.reversible.length ?
        <EmptyState title={t("standaloneAdvance.empty")} /> :
        <form className="space-y-3" onSubmit={event => {
          event.preventDefault();
          if (!valid || save.isPending) return;
          if (reversal) save.mutate({ allocation: reversal.id, basis: basis.trim() });
          else if (receipt && remaining) save.mutate({ receipt: receipt.id, amount,
            expected_debt: remaining, expected_available: receipt.available, basis: basis.trim() });
        }}>
          <Select value={selected} disabled={save.isPending} label={t("standaloneAdvance.source")}
            onChange={event => { select(event.target.value); setValue(""); setBasis(""); save.reset(); }}
            options={[{ value: "", label: t("standaloneAdvance.choose") },
              ...options.data.receipts.map(row => ({ value: "receipt:" + row.id, label:
                "#" + row.id + " · " + formatDate(row.occurred_at, undefined, language) + " · " + money(row.available) })),
              ...options.data.reversible.map(row => ({ value: "allocation:" + row.id,
                label: t("standaloneAdvance.reverseOption", { id: row.id, amount: money(row.amount) }) })),
            ]} />
          {receipt && remaining && <>
            <p className="text-sm">{t("planMoney.remaining")} {money(remaining)}</p>
            <Input label={t("standaloneAdvance.amount")} inputMode="decimal" value={value}
              disabled={save.isPending} onChange={event => setValue(event.target.value)} />
          </>}
          {(receipt || reversal) && <Input label={t(reversal ? "standaloneAdvance.reverseReason" : "standaloneAdvance.consent")}
            value={basis} maxLength={500} required disabled={save.isPending} onChange={event => setBasis(event.target.value)} />}
          {save.error && <ErrorState inFlow error={save.error} action={<Button type="button" variant="secondary" onClick={() => {
            save.reset(); void options.refetch();
          }}>{t("analyticsWorkspace.refresh")}</Button>} />}
          <Button type="submit" disabled={!valid || options.isFetching} isLoading={save.isPending}>
            {t(reversal ? "standaloneAdvance.reverse" : "standaloneAdvance.apply")}
          </Button>
        </form>}
  </Dialog>;
}
