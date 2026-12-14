import { useQuery } from "@tanstack/react-query";
import { ArrowDownLeft, ArrowRight, ArrowUpRight, Banknote, CreditCard, Landmark, RotateCcw, Wallet } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";

import { paymentsApi } from "../../../api/payments";
import { Dialog } from "../../../components/ui/Overlay";
import { formatDateTime } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import type { CashflowMethod, CashflowMovement } from "../../../types/analyticsWorkspace";
import { exactFinanceAmounts } from "../financeAmounts";
import { FinanceReadError, Jump } from "./FinanceControls";
import { financeDateFormat, financeReadOptions, movementSource, signedAmount, type MovementReport } from "./financeModel";
import type { FinanceAccess } from "./FinanceWorkspace";
import { useMovementNames } from "./useMovementNames";

const icons = { receipt: ArrowDownLeft, refund: RotateCcw, expense: ArrowUpRight };
const tender = { cash: Banknote, transfer: Landmark, card: CreditCard, other: Wallet };

export function useMovementLabels(access: FinanceAccess) {
  const { t } = useI18n();
  return {
    label: (row: CashflowMovement) => `${t(`financeCashflow.${row.kind}`)} №${row.expense ?? row.payment ?? row.id}`,
    method: (value: CashflowMethod) => t(access.pilot.reports && value === "transfer"
      ? "financePilot.transfer" : `payments.method.${value}`),
    source: (row: CashflowMovement) => access.payments && (row.kind !== "expense" || access.reports)
      ? movementSource(row) : null,
  };
}

// Open the exact payment only on demand. Its time need not match the ledger posting date.
function PaymentFacts({ row, access }: { row: CashflowMovement; access: FinanceAccess }) {
  const { language, t } = useI18n();
  const payment = useQuery({
    queryKey: ["client-payments", "movement", access.businessId, access.userId, row.client, row.payment],
    queryFn: async ({ signal }) => {
      const { results } = await paymentsApi.list({
        business: access.businessId, client: row.client!, payment: String(row.payment), q: "", kind: "", page: 1, page_size: 1,
      }, signal);
      return results.find(item => item.business === access.businessId && item.client === row.client && item.id === row.payment) ?? null;
    },
    ...financeReadOptions,
  });
  if (payment.error) return <FinanceReadError query={payment} />;
  if (payment.isPending) return <p role="status" className="fin-caption">{t("common.loading")}</p>;
  const original = payment.data;
  if (!original) return null;
  return <dl className="fin-detail">
    <div><dt>{t("payments.date")}</dt><dd>{formatDateTime(original.occurred_at, access.timezone, true, language)}</dd></div>
    {original.link && <div><dt>{t("payments.link")}</dt>
      <dd>{t(original.link.kind === "plan" ? "plans.plan" : `payments.${original.link.kind}`)} #{original.link.id}</dd>
    </div>}
    {original.reason && <div><dt>{t("payments.reason")}</dt><dd>{original.reason}</dd></div>}
  </dl>;
}

export function MovementTable({ rows, data, access, compact = false }: {
  rows: CashflowMovement[]; data: MovementReport; access: FinanceAccess; compact?: boolean;
}) {
  const { t, language } = useI18n();
  const { money } = exactFinanceAmounts(language);
  const { label, method, source } = useMovementLabels(access);
  const [selectedId, select] = useState<number>();
  const selected = rows.find(row => row.id === selectedId);
  const branches = new Map(data.branches.map(branch => [branch.id, branch.name]));
  const branch = (row: CashflowMovement) => row.branch === null ? t("financeReconciliation.noBranch") : branches.get(row.branch) ?? `#${row.branch}`;
  const number = (row: CashflowMovement) => (row.kind === "receipt" ? "+" : "") + money(signedAmount(row));
  const { names, loading } = useMovementNames(access, rows);
  const who = (row: CashflowMovement) => access.payments && row.client
    ? names?.get(row.client) || t("financePilot.patient", { id: row.client }) : null;
  const operation = (row: CashflowMovement) => row.expense ? t("financeExpenses.open")
    : t("financeReconciliation.openPayment", { id: row.payment ?? "" });
  const date = financeDateFormat(language, "date");
  const day = (value: string) => date.format(new Date(value + "T12:00:00Z"));

  return <>
    <table className={`fin-table${compact ? " fin-recent" : ""}`} aria-label={t("fin.operations")} aria-busy={loading}>
      <thead><tr>
        <th scope="col">{t("fin.operation")}</th><th scope="col">{t("fin.date")}</th>
        <th scope="col">{t("fin.method")}</th><th scope="col">{t("financeReconciliation.branch")}</th>
        <th scope="col">{t("fin.amount")}</th>
      </tr></thead>
      <tbody>{rows.map(row => {
        const Icon = icons[row.kind];
        const Method = tender[row.method];
        const to = source(row);
        return <tr key={row.id} data-kind={row.kind}>
          <td><button className="fin-id" type="button" onClick={() => select(row.id)} aria-haspopup="dialog">
            <span className="fin-glyph"><Icon size={17} aria-hidden /></span>
            <span><b>{who(row) || label(row)}</b>{who(row) && <small>{label(row)}</small>}</span>
          </button></td>
          <td><time dateTime={row.posting_date}>{day(row.posting_date)}</time>
            {row.source_date !== row.posting_date && <small>{t("financePeriods.sourceDate")} {day(row.source_date)}</small>}</td>
          <td><span className="fin-method"><Method size={15} aria-hidden />{method(row.method)}</span></td>
          <td>{branch(row)}{!compact && row.doctor_name && <small>{row.doctor_name}</small>}</td>
          <td><span className="fin-amount">{number(row)}</span>
            {to && !compact && <Link className="fin-source" aria-label={operation(row)} title={operation(row)} to={to}>
              <ArrowRight size={16} aria-hidden /></Link>}</td>
        </tr>;
      })}</tbody>
    </table>
    {selected && <Dialog title={label(selected)} open onClose={() => select(undefined)} size="sm" backdropBlur={false}
      footer={source(selected) && <Jump to={source(selected)!}>{operation(selected)}</Jump>}>
      <strong className="fin-dialog-amount">{number(selected)}</strong>
      <dl className="fin-detail">
        {who(selected) && <div><dt>{t("fin.operation")}</dt><dd>{who(selected)}</dd></div>}
        <div><dt>{t("financeReconciliation.branch")}</dt><dd>{branch(selected)}</dd></div>
        <div><dt>{t("fin.posted")}</dt><dd>{day(selected.posting_date)}</dd></div>
        {selected.source_date !== selected.posting_date &&
          <div><dt>{t("financePeriods.sourceDate")}</dt><dd>{day(selected.source_date)}</dd></div>}
        <div><dt>{t("financeCashflow.method")}</dt><dd>{method(selected.method)}</dd></div>
        {selected.doctor_name && <div><dt>{t("financeCashflow.doctor")}</dt><dd>{selected.doctor_name}</dd></div>}
        {selected.registrar_name && <div><dt>{t("financeCashflow.registrar")}</dt><dd>{selected.registrar_name}</dd></div>}
      </dl>
      {access.payments && selected.kind !== "expense" && selected.client && selected.payment &&
        <PaymentFacts row={selected} access={access} />}
      {selected.kind !== "expense" && selected.fiscal_status === "unknown" &&
        <p className="text-sm text-platforma-subtle">{t("financeCashflow.unknownFiscalStatus")}</p>}
    </Dialog>}
  </>;
}
