import { useQuery } from "@tanstack/react-query";
import { ChartPie, ChevronRight, Vault } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";

import { cashShiftsApi } from "../../../api/cashShifts";
import { Dialog } from "../../../components/ui/Overlay";
import { LoadingState } from "../../../components/ui/StateViews";
import { useI18n } from "../../../lib/i18n";
import type { Business, Id } from "../../../types";
import type { CashflowMethod } from "../../../types/analyticsWorkspace";
import { exactFinanceAmounts } from "../financeAmounts";
import { FinanceReadError, Jump, Panel } from "./FinanceControls";
import { decimal, financeReadOptions, financeRoutes, tiyn, type MovementReport } from "./financeModel";
import type { FinanceAccess } from "./FinanceWorkspace";
import type { FlowFilterProps } from "./FlowFilters";

type Props = {
  business: Business; user: Id; data: MovementReport; access: FinanceAccess;
  filter: FlowFilterProps;
};

function TenderBreakdown({ data, filter, close }: Pick<Props, "data" | "filter"> & { close?: () => void }) {
  const { t, language } = useI18n();
  const { money } = exactFinanceAmounts(language);
  const totals = new Map<CashflowMethod, { receipt: bigint; refund: bigint }>();
  const max = tiyn(data.totals.receipts);
  for (const row of data.rows) {
    if (row.kind === "expense") continue;
    const subtotal = totals.get(row.method) ?? { receipt: 0n, refund: 0n };
    subtotal[row.kind] += tiyn(row.amount);
    totals.set(row.method, subtotal);
  }
  if (!totals.size) return <p className="fin-quiet"><ChartPie size={23} aria-hidden />{t("fin.noReceipts")}</p>;
  return <div className="fin-tenders">
    {filter.methods.map(value => {
      const item = totals.get(value);
      if (!item) return null;
      const percent = max > 0n ? Number(item.receipt * 10000n / max) / 100 : 0;
      return <button key={value} type="button" disabled={filter.busy} data-method={value}
        aria-pressed={filter.filters.method === value}
        onClick={() => {
          close?.();
          filter.apply({ ...filter.filters, method: filter.filters.method === value ? undefined : value });
        }}>
        <span>{filter.method(value)}</span>
        <span className="fin-meter" aria-hidden><span style={{ width: `${percent}%` }} /></span>
        <span><b>{money(decimal(item.receipt))}</b>
          {item.refund > 0n && <small>{t("fin.refundHint", { value: money(decimal(item.refund)) })}</small>}</span>
      </button>;
    })}
  </div>;
}

function ShiftSummary({ business, user, branch, href }: {
  business: Business; user: Id; branch?: string; href: string;
}) {
  const { t, language } = useI18n();
  const { money } = exactFinanceAmounts(language);
  const shifts = useQuery({
    queryKey: ["finance-cash-status", business.id, user, branch],
    queryFn: ({ signal }) => cashShiftsApi.list(business.id,
      { branch_id: branch ? Number(branch) : undefined, state: "open" }, signal, false),
    ...financeReadOptions,
  });
  const time = new Intl.DateTimeFormat(language, { hour: "2-digit", minute: "2-digit", timeZone: business.timezone });
  const items = shifts.isSuccess ? shifts.data.shifts : [];
  return <Panel title={t("financePilot.shift")} action={items.length > 0 &&
    <span className="fin-status">{t("cashShifts.state.open")}</span>}>
    {shifts.isPending ? <LoadingState /> : shifts.error ? <FinanceReadError query={shifts} /> :
      items.length ? <div className="fin-shifts">{items.map(shift =>
        <Link key={shift.id} to={`/app/finance/shifts?branch_id=${shift.register.branch}`}>
          <span><b>{shift.register.name}</b><small>{shift.register.branch_name} · {time.format(new Date(shift.opened_at))}</small></span>
          <b title={t("fin.expected")}>{money(shift.expected_amount)}</b><ChevronRight size={16} aria-hidden />
        </Link>)}</div>
      : <div className="fin-quiet"><Vault size={23} aria-hidden />{t("financePilot.noOpenShift")}<Jump to={href}>{t("financePilot.openCash")}</Jump></div>}
    {items.length > 0 && <p className="fin-caption">{t("fin.expected")}</p>}
  </Panel>;
}

export function TodaySummary({ business, user, data, access, filter }: Props) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const showCash = access.pilot.cash && filter.filters.branch !== "unassigned";
  const href = financeRoutes(filter.filters).shifts;
  return <>
    <div className="fin-split fin-today">
      <Panel title={t("fin.tender")} action={access.payments && <Jump to="/app/payments">{t("fin.allPayments")}</Jump>}>
        <TenderBreakdown data={data} filter={filter} />
      </Panel>
      {showCash && <ShiftSummary business={business} user={user} branch={filter.filters.branch} href={href} />}
    </div>
    <div className="fin-day-links">
      {showCash && <Jump to={href}>{t("cashShifts.title")}</Jump>}
      <button type="button" className="fin-jump" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <ChartPie size={16} aria-hidden />{t("fin.tender")}
      </button>
    </div>
    <Dialog open={open} onClose={() => setOpen(false)} title={t("fin.tender")} size="sm" backdropBlur={false}
      footer={access.payments && <Jump to="/app/payments">{t("fin.allPayments")}</Jump>}>
      <TenderBreakdown data={data} filter={filter} close={() => setOpen(false)} />
    </Dialog>
  </>;
}
