import { ArrowDownUp, CheckCheck, ChevronRight, MoreHorizontal, Search, Star, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useSearchParams } from "react-router";

import { CrmPagination } from "../../../components/crm/CrmPagination";
import { Button } from "../../../components/ui/Button";
import { Input } from "../../../components/ui/Input";
import { Dialog } from "../../../components/ui/Overlay";
import { useI18n } from "../../../lib/i18n";
import type { Business, Id } from "../../../types";
import type { CashflowGroup, CashflowMovement, CashflowTotals } from "../../../types/analyticsWorkspace";
import { CashflowShiftDialog } from "../CashflowShiftDialog";
import { exactFinanceAmounts } from "../financeAmounts";
import { Figure } from "./FinanceControls";
import type { FinanceAccess } from "./FinanceWorkspace";
import { decimal, financeDateFormat, orderedRows, periodForGroup, periodLabel, reportForCash, signedAmount, tiyn, type MovementReport } from "./financeModel";
import { AppliedFilters, FlowFilters, type FlowFilterProps } from "./FlowFilters";
import { MovementTable, useMovementLabels } from "./MovementTable";
import { useMovementNames } from "./useMovementNames";

export type Kind = CashflowMovement["kind"] | "outflow" | "";
const amounts = { receipt: "receipts", refund: "refunds", expense: "expenses", "": "net" } as const;

export function FlowTotals({ totals, kind, onSelect }: {
  totals: CashflowTotals; kind: Kind; onSelect?: (kind: Kind) => void;
}) {
  const { t, language } = useI18n();
  const { money } = exactFinanceAmounts(language);
  return <div className="fin-stats">
    {(["receipt", "refund", "expense", ""] as const).map(id => (
      <Figure key={amounts[id]} title={t(`financeCashflow.${amounts[id]}`)}
        value={money(totals[amounts[id]] ?? (id === "expense" ? "0.00" : null))}
        accent={!id} active={id ? id === kind : undefined}
        onClick={onSelect && (() => onSelect(id === kind ? "" : id))} />
    ))}
  </div>;
}

type Props = {
  business: Business; user: Id; data: MovementReport; access: FinanceAccess; kind: Kind;
  filter: FlowFilterProps; group?: MovementReport["groups"][number]; exportMenu: ReactNode;
  save: () => void; saved: boolean; groups: CashflowGroup[];
  change: (view: { kind?: Kind; bucket?: string; grouped?: boolean; oldest?: boolean }, by?: CashflowGroup) => void;
};

function GroupRows({ data, filter, oldest, change }: Pick<Props, "data" | "filter" | "change"> & { oldest: boolean }) {
  const { t, language } = useI18n();
  const { money } = exactFinanceAmounts(language);
  const date = financeDateFormat(language);
  const groups = oldest ? data.groups : [...data.groups].reverse();
  return <div className="fin-groups">
    {groups.map(item => {
      const range = periodForGroup(item.date, filter.filters.group_by, filter.filters);
      return <button key={item.date} type="button" disabled={filter.busy}
        onClick={() => change({ bucket: item.date, grouped: false })}>
        <strong>{periodLabel(date, range)}</strong>
        {(["receipts", "refunds", "expenses", "net"] as const).map(key => <span key={key}>
          <small>{t(`financeCashflow.${key}`)}</small>{money(item[key] ?? "0.00")}
        </span>)}<ChevronRight size={17} aria-hidden />
      </button>;
    })}
  </div>;
}

export function FlowLedger({ business, user, data, access, filter, kind, group, groups, change, exportMenu, save, saved }: Props) {
  const { t, language } = useI18n();
  const { money } = exactFinanceAmounts(language);
  const { label, method } = useMovementLabels(access);
  const [params] = useSearchParams();
  const [search, setSearch] = useState("");
  const [extras, setExtras] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const { daily, filters, busy } = filter;
  const oldest = params.get("order") === "asc";
  const grouped = !daily && params.get("view") === "groups" && !group && !kind;
  const checkable = !daily && reportForCash(filters);
  const term = search.trim().toLocaleLowerCase(language);
  const branchNames = new Map(data.branches.map(branch => [branch.id, branch.name]));
  const lookup = useMovementNames(access, grouped || !term ? [] : data.rows, term);
  const selected = orderedRows(data.rows.filter(row => {
    if (group && row.group !== group.date) return false;
    if (kind === "outflow" ? row.kind === "receipt" : kind && row.kind !== kind) return false;
    return grouped || !term || [label(row), method(row.method), access.payments && row.client,
      row.client && lookup.names?.get(row.client), row.doctor_name, row.registrar_name,
      row.branch && branchNames.get(row.branch), row.amount, row.posting_date].filter(Boolean)
      .join(" ").toLocaleLowerCase(language).includes(term);
  }), oldest);
  const visiblePage = Math.min(page, Math.max(1, Math.ceil(selected.length / pageSize)));
  const rows = selected.slice((visiblePage - 1) * pageSize, visiblePage * pageSize);
  const viewSum = selected.reduce((sum, row) => sum + tiyn(signedAmount(row)), 0n);
  const sort = <button type="button" className="fin-sort" onClick={() => { setExtras(false); setPage(1); change({ oldest: !oldest }); }}>
    <ArrowDownUp size={15} aria-hidden />{t(oldest ? "fin.oldest" : "fin.newest")}
  </button>;
  const controls = !daily && <>
    <button type="button" className="fin-jump" disabled={busy} onClick={() => { setExtras(false); save(); }}>
      <Star size={16} fill={saved ? "currentColor" : "none"} aria-hidden />{t("fin.save")}
    </button>
    {checkable && <CashflowShiftDialog business={business} userId={user}
      filters={{ start: filters.start, end: filters.end, branch: filters.branch }} trigger={<>
        <CheckCheck size={17} aria-hidden />{t("fin.compareShift")}</>} />}
  </>;
  const count = grouped ? data.groups.length : selected.length;
  const focusKind = kind && (kind === "outflow" ? t("fin.outflow") : t(`financeCashflow.${amounts[kind]}`));
  const dateFormat = financeDateFormat(language);
  const groupRange = group && periodForGroup(group.date, filters.group_by, filters);
  return <section className="fin-panel fin-ledger" id="fin-operations">
    <div className="fin-ledger-tools">
      <h2>{t("fin.operations")} <span className="fin-count">{count}</span></h2>
      {!grouped && <div className="fin-search">
        <Input type="search" leftIcon={<Search size={16} />} aria-label={t("fin.search")} value={search} placeholder={t("common.search")}
          onChange={event => { setPage(1); setSearch(event.target.value); }} />
      </div>}
      <FlowFilters {...filter} />
      {daily ? exportMenu : <Button variant="secondary" size="icon" className="fin-more" aria-label={t("mobile.more")}
        onClick={() => setExtras(true)}><MoreHorizontal size={19} aria-hidden /></Button>}
    </div>
    {!daily && <div className="fin-choices">
      <div className="fin-switch" role="group" aria-label={t("financeCashflow.group")}>
        <button type="button" aria-pressed={!grouped && !group} disabled={busy}
          onClick={() => { setPage(1); change({ grouped: false, bucket: "" }); }}>{t("fin.list")}</button>
        {groups.map(value => <button type="button" key={value} disabled={busy} aria-pressed={(grouped || !!group) && filters.group_by === value}
          onClick={() => { setSearch(""); setPage(1); change({ kind: "", grouped: true, bucket: "" }, value); }}>
          <span className="fin-long">{t(`financeCashflow.${value}`)}</span><span className="fin-short">{t(`fin.${value}`)}</span>
        </button>)}
      </div>
      <div className="fin-choice-tools">{controls}</div>
    </div>}
    <Dialog title={t("fin.operations")} open={extras} onClose={() => setExtras(false)} size="sm" backdropBlur={false}>
      <div className="fin-extra-actions">{controls}{sort}</div>
    </Dialog>
    <div className="fin-ledger-scope">
      <AppliedFilters {...filter} />
      {focusKind && <div className="fin-chips"><button type="button" aria-label={`${t("common.clear")} ${focusKind}`} onClick={() => change({ kind: "" })}>
        {focusKind}<X size={14} aria-hidden /></button></div>}
      {groupRange && <div className="fin-chips"><button type="button" aria-label={`${t("common.clear")} ${periodLabel(dateFormat, groupRange)}`}
        onClick={() => change({ bucket: "", grouped: true })}>
        {periodLabel(dateFormat, groupRange)}
        <X size={14} aria-hidden /></button></div>}
      {lookup.loading && <span role="status">{t("common.loading")}</span>}
      {lookup.partial && <span role="status">{t("fin.narrowName")}</span>}
      {lookup.failed && <span role="status">{t("fin.nameUnavailable")}</span>}
      {!grouped && !lookup.loading && (term || kind) && <span role="status">{t("fin.selection", { value: money(decimal(viewSum)) })}</span>}
      {data.rows.length > 1 && sort}
    </div>
    {group && <div className="fin-group-total"><FlowTotals totals={group} kind="" /></div>}
    {grouped && data.groups.length > 0 ? <GroupRows data={data} filter={filter} oldest={oldest} change={change} />
      : rows.length ? <MovementTable rows={rows} access={access} data={data} />
      : lookup.loading ? null
      : <div className="fin-quiet"><Search size={24} aria-hidden />
          {t(term || kind || group || filters.method || filters.doctor_id || filters.registrar_id
            ? "fin.noMatches" : daily ? "fin.noneToday" : "financeCashflow.empty")}
          {(term || kind || group) && <button className="fin-jump" type="button" onClick={() => {
            setSearch(""); change({ kind: "", bucket: "" });
          }}>{t("common.reset")}</button>}
        </div>}
    {!grouped && selected.length > 10 && <CrmPagination compact shown={rows.length} total={selected.length}
      page={visiblePage} pageSize={pageSize} onPageChange={setPage} onPageSizeChange={size => { setPage(1); setPageSize(size); }}
      previousLabel={t("pagination.previous")} nextLabel={t("pagination.next")} />}
  </section>;
}
