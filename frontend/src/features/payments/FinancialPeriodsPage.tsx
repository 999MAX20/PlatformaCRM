import { FinanceScreen, Records } from "../analytics/finance/FinancePanels";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Link } from "react-router";

import { normalizeAppError } from "../../api/appError";
import { financialPeriodsApi, type PeriodCommand, type PeriodDetail, type FinancialPeriod } from "../../api/financialPeriods";
import { Button } from "../../components/ui/Button";
import { Surface } from "../../components/ui/Card";
import { calendarText } from "../../components/ui/calendarText";
import { Input } from "../../components/ui/Input";
import { Dialog } from "../../components/ui/Overlay";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { formatMoney } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { useAuth } from "../auth/AuthProvider";

export default function FinancialPeriodsPage() {
  const { business, error, isLoading } = useActiveBusiness();
  const { user } = useAuth();
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  return <PeriodsWorkspace key={`${business.id}:${user.id}`} business={business.id} user={user.id} />;
}

function PeriodsWorkspace({ business, user }: { business: Id; user: Id }) {
  const { t } = useI18n();
  const cache = useQueryClient();
  const [current, setCurrent] = useState<Id | null>(null);
  const [creating, setCreating] = useState(false);
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const lastSubmission = useRef<{ payload: string; key: string } | null>(null);
  const queryKey = ["financial-periods", user, business];
  const list = useQuery({ queryKey, queryFn: ({ signal }) => financialPeriodsApi.list(business, signal), retry: false });
  const selected = current ?? undefined;
  const detail = useQuery({
    queryKey: [...queryKey, selected], enabled: selected !== undefined && !list.error,
    queryFn: ({ signal }) => financialPeriodsApi.detail(business, selected!, signal), retry: false, gcTime: 0,
  });
  const submit = useMutation({
    mutationFn: (command: PeriodCommand) => {
      const payload = JSON.stringify(command);
      if (lastSubmission.current?.payload !== payload) lastSubmission.current = { payload, key: crypto.randomUUID() };
      return financialPeriodsApi.submit(business, command, lastSubmission.current.key);
    },
    onSuccess: id => { setCurrent(id); setCreating(false); return cache.invalidateQueries({ queryKey }); },
    onError: (error, command) => {
      if (command.action === "close" && normalizeAppError(error).status === 409) void detail.refetch();
    },
  });
  if (list.isPending) return <LoadingState scope="page" />;
  if (list.error) return <ErrorState error={list.error} onReadRetry={() => list.refetch()} />;
  const data = list.data;
  return <FinanceScreen title={t("financePeriods.title")} busy={list.isFetching} actions={<>
      {data.can_manage && <Button onClick={() => { setCreating(true); setStart(""); setEnd(""); submit.reset(); }}>{t("financePeriods.create")}</Button>}
  </>}>
    <section className="fin-group">
      <div className="fin-bar"><h2>{t("fin.periodList")}</h2>
        <Link className="fin-ctrl" to="/app/finance/reconciliation">{t("financeReconciliation.title")}</Link></div>
      {data.periods.length === 0 ? <EmptyState title={t("financePeriods.empty")} /> :
        <Records label={t("fin.periodList")} rows={data.periods} rowKey={row => row.id} columns={[
          { title: t("analyticsWorkspace.period"), cell: row => <strong>{calendarText(row.start)} – {calendarText(row.end)}</strong> },
          { title: t("fin.status"), cell: row => <span className={"fin-tag " + (!row.closed_at ? "ok" : "")}>
            {t(row.closed_at ? "financePeriods.closed" : "financePeriods.open")}</span> },
          { title: t("fin.details"), cell: row => <button className="fin-ctrl" onClick={() => {
            submit.reset(); setCurrent(row.id);
          }}>{t("fin.composition")}</button> },
        ]} />}
    </section>
    <div className="fin-info"><p>{t("financePeriods.coverage")}</p>
      <Link className="fin-ctrl" to="/app/analytics?tab=finance">{t("analyticsWorkspace.finance")}</Link></div>
    <Dialog title={t("fin.composition")} open={selected !== undefined && !creating} size="lg" fitVisualViewport backdropBlur={false}
      onClose={() => { if (!submit.isPending) setCurrent(null); }}>
        {detail.isPending ? <LoadingState /> : detail.error ? <ErrorState error={detail.error} onReadRetry={() => detail.refetch()} /> :
          detail.data && <PeriodReportPanel key={`${detail.data.id}:${detail.data.report.revision}:${detail.data.late_facts.map(fact => fact.id).join(",")}`}
            business={business} user={user} period={detail.data} periods={data.periods} canManage={data.can_manage} busy={submit.isPending}
            error={creating ? null : submit.error} onRefresh={() => { submit.reset(); void detail.refetch(); }}
            submit={command => submit.mutate(command)} />}
    </Dialog>
    <Dialog title={t("financePeriods.create")} open={creating}
      onClose={() => { if (!submit.isPending) { submit.reset(); setCreating(false); } }} size="sm">
      <form className="fin-editor space-y-4" onSubmit={event => { event.preventDefault(); submit.mutate({ action: "create", start, end }); }}>
        <Input label={t("financePeriods.start")} type="date" required value={start} onChange={event => setStart(event.target.value)} />
        <Input label={t("financePeriods.end")} type="date" required value={end} min={start} onChange={event => setEnd(event.target.value)} />
        {submit.error && <ErrorState error={submit.error} />}
        <Button type="submit" isLoading={submit.isPending} disabled={!start || !end || start >= end}>{t("common.save")}</Button>
      </form>
    </Dialog>
  </FinanceScreen>;
}

function PeriodReportPanel({ business, user, period, periods, canManage, busy, error, onRefresh, submit }: {
  business: Id; user: Id; period: PeriodDetail; periods: FinancialPeriod[]; canManage: boolean; busy: boolean; error: unknown;
  onRefresh: () => void; submit: (command: PeriodCommand) => void;
}) {
  const { t, language } = useI18n();
  const [acknowledged, setAcknowledged] = useState(false);
  const [chosen, setChosen] = useState("");
  const [target, setTarget] = useState("");
  const [postingDate, setPostingDate] = useState("");
  const [reason, setReason] = useState("");
  const targets = periods.filter(item => !item.closed_at && item.start >= period.end);
  const unreconciled = period.closed_at ? 0 : period.report.unreconciled_payments ?? 0;
  const firstConflict = period.report.unreconciled_payment_date;
  const reconciliation = firstConflict ? "?" + new URLSearchParams({ start: firstConflict, end: firstConflict }) : "";
  return <Surface padding="md" as="section" className="min-w-0 space-y-4">
    <div>
      <h2 className="text-lg font-semibold">{calendarText(period.start)} – {calendarText(period.end)}</h2>
      <p className="text-sm text-platforma-subtle">{t("financePeriods.end")} {calendarText(period.end)}</p>
      <p role="status" className="text-sm font-medium">{t(period.closed_at ? "financePeriods.closed" : "financePeriods.open")}</p>
    </div>
    <p className="text-sm text-platforma-subtle">{t("financePeriods.coverage")}</p>
    {unreconciled > 0 && <StatusNotice tone="warning" className="max-w-none"
      title={t("financePeriods.reconcileBeforeClose")}
      description={t("financePeriods.unreconciledPayments", { count: unreconciled })}
      action={<Link className="platforma-focus-ring inline-flex min-h-11 items-center underline underline-offset-4"
        to={`/app/finance/reconciliation${reconciliation}`}>{t("financeReconciliation.title")}</Link>} />}
    {!period.report.count && <p className="text-sm text-platforma-subtle">{t("financePeriods.noFacts")}</p>}
    <dl className="grid gap-3 sm:grid-cols-2">
      {(["receipts", "refunds", "charges", "allocations"] as const).map(metric => <div key={metric}>
        <dt className="text-sm text-platforma-subtle">{t(`financePeriods.${metric}`)}</dt>
        <dd className="font-semibold tabular-nums">{period.report.count ? formatMoney(period.report[metric], "KZT", language) : "—"}</dd>
      </div>)}
      {period.report.expenses && <div><dt>{t("financeCashflow.expenses")}</dt>
        <dd className="font-semibold tabular-nums">{formatMoney(period.report.expenses, "KZT", language)}</dd></div>}
    </dl>
    {period.report.count > 0 && <PeriodFacts business={business} user={user} period={period} />}
    {error != null && !unreconciled && <ErrorState error={error} action={<Button variant="secondary" onClick={onRefresh}>{t("analyticsWorkspace.refresh")}</Button>} />}
    {canManage && !period.closed_at && !unreconciled && <form className="space-y-3 border-t border-platforma-border pt-3" onSubmit={event => {
      event.preventDefault();
      if (acknowledged) submit({ action: "close", periodId: period.id, revision: period.report.revision, acknowledged: true });
    }}>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="platforma-focus-ring mt-0.5 size-5 shrink-0" checked={acknowledged}
          onChange={event => setAcknowledged(event.target.checked)} />
        {t("financePeriods.acknowledge")}
      </label>
      <Button type="submit" disabled={!acknowledged} isLoading={busy}>{t("financePeriods.close")}</Button>
    </form>}
    {period.closed_at && period.late_facts.length > 0 && <section className="space-y-3 border-t border-platforma-border pt-3">
      <h3 className="font-semibold">{t("financePeriods.late")}</h3>
      {!canManage || !targets.length ? <ul className="space-y-1 text-sm">
        {period.late_facts.map(fact => <li key={fact.id}>#{fact.id} · {calendarText(fact.source_date)} · {formatMoney(fact.amount, "KZT", language)}</li>)}
      </ul> : <form className="fin-editor space-y-3" onSubmit={event => {
        event.preventDefault();
        submit({ action: "post-late", periodId: period.id, target_id: Number(target), event_id: Number(chosen),
          posting_date: postingDate, reason });
      }}>
        <Select label={t("financePeriods.fact")} value={chosen} onChange={event => setChosen(event.target.value)} required
          options={[{ value: "", label: t("common.select") }, ...period.late_facts.map(fact => ({
            value: String(fact.id), label: `#${fact.id} · ${calendarText(fact.source_date)} · ${formatMoney(fact.amount, "KZT", language)}`,
          }))]} />
        <Select label={t("financePeriods.target")} value={target} onChange={event => setTarget(event.target.value)} required
          options={[{ value: "", label: t("common.select") }, ...targets.map(item => ({
            value: String(item.id), label: `${calendarText(item.start)} – ${calendarText(item.end)}`,
          }))]} />
        <Input label={t("financePeriods.postingDate")} type="date" required value={postingDate} onChange={event => setPostingDate(event.target.value)} />
        <Input label={t("financePeriods.reason")} maxLength={300} required value={reason} onChange={event => setReason(event.target.value)} />
        <Button type="submit" isLoading={busy} disabled={!chosen || !target || !postingDate || !reason.trim()}>{t("financePeriods.post")}</Button>
      </form>}
    </section>}
  </Surface>;
}

const factKinds: Record<string, string> = {
  receipt: "payments.receipt", refund: "payments.refundKind", expense: "financeCashflow.expense",
  charge: "finance.accrualRegister.charge", booked_charge: "finance.accrualRegister.booked_charge",
  plan_charge: "finance.accrualRegister.plan_charge", plan_charge_reversal: "finance.accrualRegister.plan_charge_reversal",
  allocation: "financePeriods.allocations", allocation_reversal: "finance.accrualRegister.reversedAllocation",
};

function PeriodFacts({ business, user, period }: { business: Id; user: Id; period: PeriodDetail }) {
  const { t, language } = useI18n();
  const [open, setOpen] = useState(false);
  const [cursors, setCursors] = useState([0]);
  const cursor = cursors.at(-1) ?? 0;
  const rows = useQuery({
    queryKey: ["period-facts", user, business, period.id, period.report.revision, cursor], enabled: open,
    queryFn: ({ signal }) => financialPeriodsApi.facts(business, period.id, cursor, signal), retry: false, gcTime: 0,
  });
  return <details onToggle={event => setOpen(event.currentTarget.open)} className="border-t border-platforma-border pt-2">
    <summary className="platforma-focus-ring min-h-11 cursor-pointer py-2 text-sm font-semibold">{t("financePeriods.factList")}</summary>
    {open && (rows.isPending ? <LoadingState /> : rows.error ? <ErrorState error={rows.error} onReadRetry={() => rows.refetch()} /> :
      <div className="space-y-3">
        <ul className="divide-y divide-platforma-border text-sm">
          {rows.data.items.map(row => <li key={row.id} className="space-y-1 py-3">
            <p className="font-medium">{t(factKinds[row.kind] || "financePeriods.fact")} #{row.id} · {formatMoney(row.amount, "KZT", language)}</p>
            <p>{t("financePeriods.sourceDate")} {calendarText(row.source_date)}</p>
            <p>{t("financePeriods.postingDate")} {calendarText(row.posting_date)}</p>
          </li>)}
        </ul>
        {(cursors.length > 1 || rows.data.next) && <div className="flex flex-wrap gap-2">
          <Button variant="secondary" disabled={cursors.length === 1} onClick={() => setCursors(current => current.slice(0, -1))}>{t("pagination.previous")}</Button>
          <Button variant="secondary" disabled={rows.data.next === null} onClick={() => {
            if (rows.data.next !== null) setCursors(current => [...current, rows.data.next!]);
          }}>{t("pagination.next")}</Button>
        </div>}
      </div>)}
  </details>;
}
