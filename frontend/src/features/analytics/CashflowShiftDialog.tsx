import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { analyticsApi } from "../../api/analytics";
import { Button } from "../../components/ui/Button";
import { Dialog } from "../../components/ui/Overlay";
import { Select } from "../../components/ui/Select";
import { EmptyState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { useAuth } from "../auth/AuthProvider";
import { formatDateTime, formatMoney } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { canOpenFinanceSettings } from "../../lib/permissions";
import type { Business, Id } from "../../types";
import type { CashflowShiftCheck, CashflowShiftScope } from "../../types/analyticsWorkspace";
import { FinanceReadError } from "./finance/FinanceControls";
import { CashflowAccountPreview } from "./CashflowAccountPreview";

const amounts = [
  ["opening", "financeCashflow.opening"], ["receipts", "financeCashflow.receipts"],
  ["refunds", "financeCashflow.refunds"], ["net", "financeCashflow.net"],
  ["closing", "financeCashflow.shiftClosing"], ["counted", "cashShifts.counted_amount"],
  ["difference", "cashShifts.difference"],
] as const;

export function CashflowShiftDialog(props: { business: Business; userId: Id; filters: CashflowShiftScope; trigger?: React.ReactNode }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return <>
    <Button variant={props.trigger ? "ghost" : "secondary"} className={props.trigger ? "fin-jump" : undefined}
      aria-label={t("financeCashflow.shiftCheck")} onClick={() => setOpen(true)}>{props.trigger ?? t("financeCashflow.shiftCheck")}</Button>
    <Dialog title={t("financeCashflow.shiftCheck")} backdropBlur={false} open={open} onClose={() => setOpen(false)} size="lg">
      {open && <ShiftCheck {...props} />}
    </Dialog>
  </>;
}

function ShiftCheck({ business, userId, filters }: { business: Business; userId: Id; filters: CashflowShiftScope }) {
  const { t, language } = useI18n();
  const { user } = useAuth();
  const [shift, setShift] = useState(0);
  const key = ["cashflow-shift-check", business.id, userId, filters];
  const list = useQuery({
    queryKey: key, queryFn: ({ signal }) => analyticsApi.cashflowShifts(business.id, filters, signal),
    retry: false, gcTime: 0,
  });
  const detail = useQuery({
    queryKey: [...key, shift], queryFn: ({ signal }) => analyticsApi.cashflowShiftCheck(business.id, filters, shift, signal),
    enabled: shift > 0 && !list.error && Boolean(list.data?.shifts.some(item => item.id === shift)), retry: false, gcTime: 0,
  });
  if (list.error) return <FinanceReadError query={list} />;
  if (!list.data) return <LoadingState />;
  if (!list.data.shifts.length) return <EmptyState title={t("financeCashflow.shiftEmpty")} />;

  const formatTime = (value: string) => formatDateTime(value, business.timezone, true, language);
  const available = list.data.shifts.some(item => item.id === shift);
  return <div className="space-y-4">
    <p className="text-sm text-platforma-subtle">{t("financeCashflow.shiftScope")}</p>
    <Select label={t("financeCashflow.shiftPicker")} value={available ? shift : ""}
      options={[{ value: "", label: t("financeCashflow.shiftPick") }, ...list.data.shifts.map(item => ({
        value: item.id, label: `${item.register.branch_name} · ${item.register.name} · ${formatTime(item.opened_at)} · #${item.id}`,
      }))]} onChange={event => setShift(Number(event.target.value))} />
    {list.data.more && <p className="text-sm text-platforma-subtle">{t("financeCashflow.shiftLimit")}</p>}
    {available && (detail.error ? <FinanceReadError query={detail} />
      : detail.data ? <ShiftAmounts value={detail.data} countedAt={formatTime(detail.data.counted_at)} /> : <LoadingState />)}
    {available && detail.data && detail.data.state !== "incomplete" && canOpenFinanceSettings(user, business.id) &&
      <CashflowAccountPreview key={shift} business={business.id} shift={shift} userId={userId} />}
  </div>;
}

function ShiftAmounts({ value, countedAt }: { value: CashflowShiftCheck; countedAt: string }) {
  const { t, language } = useI18n();
  return <div className="space-y-3">
    <StatusNotice tone={value.state === "balanced" ? "success" : "warning"}
      title={t(`financeCashflow.shiftState.${value.state}`)} />
    <p className="text-sm text-platforma-subtle">{t("financeCashflow.shiftCountedAt", { date: countedAt })}</p>
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
      {value.expenses && <div><dt>{t("financeCashflow.expenses")}</dt><dd className="font-semibold tabular-nums">{formatMoney(value.expenses, value.currency, language)}</dd></div>}
      {amounts.map(([key, label]) => <div key={key} className="min-w-0">
        <dt className="text-sm text-platforma-subtle">{t(label)}</dt>
        <dd className="break-words font-semibold tabular-nums">
          {value[key] === null ? "—" : formatMoney(value[key], value.currency, language)}
        </dd>
      </div>)}
    </dl>
  </div>;
}
