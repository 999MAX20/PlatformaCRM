import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { financeAccountsApi, type CashflowPreviewAccount } from "../../api/financeAccounts";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Select } from "../../components/ui/Select";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { formatMoney } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";

type PreviewScope = { business: Id; shift: Id; userId: Id };

export function CashflowAccountPreview(props: PreviewScope) {
  const { t } = useI18n();
  const panel = useId();
  const [open, setOpen] = useState(false);
  return <div className="space-y-3 border-t border-platforma-border pt-3">
    <Button type="button" variant="secondary" aria-expanded={open} aria-controls={panel}
      onClick={() => setOpen(!open)}>{t("cashflowPreview.title")}</Button>
    <section id={panel} hidden={!open}>{open && <BankSelection {...props} />}</section>
  </div>;
}

function BankSelection({ business, shift, userId }: PreviewScope) {
  const { t } = useI18n();
  const [bank, setBank] = useState(0);
  const query = useQuery({ queryKey: ["cashflow-preview-banks", userId, business, shift], retry: false, gcTime: 0,
    queryFn: ({ signal }) => financeAccountsApi.previewBanks(business, shift, signal) });
  if (query.isPending) return <LoadingState />;
  if (query.error || !query.data) return <ErrorState error={query.error} onReadRetry={query.refetch} />;
  if (!query.data.items.length) return <p className="text-sm text-platforma-subtle">{t("cashflowPreview.noBank")}</p>;
  return <div className="space-y-3">
    <p className="text-sm text-platforma-subtle">{t("cashflowPreview.scope")}</p>
    <Select label={t("financeAccounts.bank")} value={bank || ""} onChange={event => setBank(Number(event.target.value))}
      options={[{ value: "", label: t("cashflowPreview.choose") }, ...query.data.items.map(row => ({ value: row.id, label: row.name }))]} />
    {query.data.more && <p className="text-sm text-platforma-subtle">{t("cashflowPreview.limit")}</p>}
    {bank > 0 && <ComparisonForm key={bank} business={business} shift={shift} userId={userId} bank={bank} />}
  </div>;
}

const blank = { expense: "", transfer: "", bank_opening: "", bank_control: "" };
function ComparisonForm({ business, shift, userId, bank }: PreviewScope & { bank: Id }) {
  const { t, language } = useI18n();
  const [fields, setFields] = useState(blank);
  const result = useRef<HTMLDivElement>(null);
  const query = useQuery({ queryKey: ["cashflow-preview-drafts", userId, business, shift, bank], retry: false, gcTime: 0,
    queryFn: ({ signal }) => financeAccountsApi.previewDrafts(business, shift, bank, signal) });
  const mutation = useMutation({ retry: false, mutationFn: () => financeAccountsApi.previewCashflow(business, {
    shift, bank, expense: Number(fields.expense), transfer: Number(fields.transfer),
    bank_opening: fields.bank_opening.trim().replace(",", ".") || null,
    bank_control: fields.bank_control.trim().replace(",", ".") || null,
  }) });
  useEffect(() => {
    if (mutation.data?.state === "preview") result.current?.focus();
  }, [mutation.data]);
  const set = (key: keyof typeof blank, value: string) => {
    setFields(current => ({ ...current, [key]: value }));
    mutation.reset();
  };
  if (query.isPending) return <LoadingState />;
  if (query.error || !query.data) return <ErrorState error={query.error} onReadRetry={query.refetch} />;
  const { expenses, transfers } = query.data;
  if (!expenses.items.length || !transfers.items.length) {
    return <p className="text-sm text-platforma-subtle">{t("cashflowPreview.noDrafts")}</p>;
  }
  const choose = { value: "", label: t("cashflowPreview.choose") };
  const ready = Boolean(fields.expense && fields.transfer);
  const money = (amount: string) => formatMoney(amount, "KZT", language);
  return <div className="space-y-3">
    <form className="grid gap-3 sm:grid-cols-2" onSubmit={event => {
      event.preventDefault();
      if (ready && !mutation.isPending) mutation.mutate();
    }}>
      <Select label={t("cashflowPreview.expense")} value={fields.expense} disabled={mutation.isPending}
        onChange={event => set("expense", event.target.value)} options={[choose, ...expenses.items.map(row => ({
          value: row.id, label: `#${row.id} ${row.title} (${money(row.amount)})`,
        }))]} />
      <Select label={t("cashflowPreview.transfer")} value={fields.transfer} disabled={mutation.isPending}
        onChange={event => set("transfer", event.target.value)} options={[choose, ...transfers.items.map(row => ({
          value: row.id, label: `#${row.id} ${t(row.source_register_id ? "cashflowPreview.cashToBank" : "cashflowPreview.bankToCash")} (${money(row.amount)})`,
        }))]} />
      <Input label={t("cashflowPreview.bankOpening")} inputMode="decimal" maxLength={16} value={fields.bank_opening}
        disabled={mutation.isPending} onChange={event => set("bank_opening", event.target.value)} />
      <Input label={t("cashflowPreview.bankControl")} inputMode="decimal" maxLength={16} value={fields.bank_control}
        disabled={mutation.isPending} onChange={event => set("bank_control", event.target.value)} />
      <Button type="submit" variant="secondary" disabled={!ready} isLoading={mutation.isPending}>
        {t("cashflowPreview.calculate")}
      </Button>
    </form>
    {(expenses.more || transfers.more) && <p className="text-sm text-platforma-subtle">{t("cashflowPreview.limit")}</p>}
    {mutation.error && <ErrorState error={mutation.error} />}
    {mutation.data?.state === "incomplete_shift" && <p role="status">{t("financeCashflow.shiftState.incomplete")}</p>}
    {mutation.data?.state === "preview" && <div ref={result} tabIndex={-1} className="space-y-3" aria-live="polite">
      <div className="grid gap-4 sm:grid-cols-2">
        <PreviewAmounts account={mutation.data.cash} />
        <PreviewAmounts account={mutation.data.bank} />
      </div>
      <p className="text-sm">{t("cashflowPreview.externalNet")}: {money(mutation.data.net)}</p>
      <p className="text-sm">{t("cashflowPreview.internalNet")}: {money(mutation.data.internal_net)}</p>
    </div>}
  </div>;
}

const amounts = [
  ["opening", "financeCashflow.opening"], ["recorded", "cashflowPreview.cashNet"], ["expense", "cashflowPreview.expense"],
  ["transfer", "cashflowPreview.transfer"], ["closing", "cashflowPreview.projected"],
  ["control", "cashflowPreview.control"], ["difference", "cashShifts.difference"],
] as const;

function PreviewAmounts({ account }: { account: CashflowPreviewAccount }) {
  const { t, language } = useI18n();
  return <div className="min-w-0">
    <h3 className="mb-2 break-words font-semibold">{account.name}</h3>
    <dl className="space-y-1 text-sm">
      {amounts.filter(([key]) => key !== "recorded" || account.recorded !== null).map(([key, label]) => <div key={key} className="flex flex-wrap justify-between gap-x-2">
        <dt className="text-platforma-subtle">{t(label)}</dt>
        <dd className="tabular-nums">{account[key] === null ? "—" : formatMoney(account[key], "KZT", language)}</dd>
      </div>)}
    </dl>
  </div>;
}
