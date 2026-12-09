import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { normalizeAppError } from "../../api/appError";

import { budgetKinds, budgetScenarios, type BudgetKind, type Forecast } from "../../api/budgetScenarios";
import { usePageHeader } from "../../components/layout/PageHeaderContext";
import { Button } from "../../components/ui/Button";
import { Surface } from "../../components/ui/Card";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { formatDate } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Business, Id } from "../../types";
import { exactFinanceAmounts } from "../analytics/financeAmounts";
import { useAuth } from "../auth/AuthProvider";
import { BudgetScenarioEditor } from "./BudgetScenarioEditor";

const linkStyle = "platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4";

export default function BudgetScenariosPage() {
  const { business, error, isLoading } = useActiveBusiness();
  const { user } = useAuth();
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  return <BudgetWorkspace business={business} user={user.id} key={`${business.id}:${user.id}`} />;
}

function BudgetWorkspace({ business, user }: { business: Business; user: Id }) {
  const { t } = useI18n();
  const { setPageHeader } = usePageHeader();
  const client = useQueryClient();
  const [kind, setKind] = useState<BudgetKind>();
  const [branch, setBranch] = useState<Id>();
  const [pages, setPages] = useState<(Id | undefined)[]>([undefined]);
  const [selected, setSelected] = useState<Id>();
  const [revision, setRevision] = useState<number>();
  const [editing, setEditing] = useState<"create" | Forecast>();
  const prefix = ["budget-scenarios", business.id, user] as const;
  const list = useQuery({
    queryKey: [...prefix, kind, branch, pages.at(-1)],
    queryFn: ({ signal }) => budgetScenarios.list(business.id, { kind, branch, before: pages.at(-1) }, signal),
    retry: false, gcTime: 0,
  });
  const detail = useQuery({
    queryKey: [...prefix, "detail", selected, revision], enabled: selected !== undefined && list.isSuccess,
    queryFn: ({ signal }) => budgetScenarios.detail(business.id, selected!, revision, signal),
    retry: false, gcTime: 0,
  });
  const download = useMutation({
    mutationFn: (row: Forecast) => budgetScenarios.export(business.id, row.id, row.revision, row.cash_activity?.revision),
  });
  useEffect(() => {
    setPageHeader({ title: t("budget.title") });
    return () => setPageHeader(null);
  }, [setPageHeader, t]);
  const data = list.isSuccess ? list.data : undefined;
  const forecast = detail.isSuccess ? detail.data : undefined;
  const select = (id?: Id, version?: number) => {
    setSelected(id);
    setRevision(version);
    download.reset();
  };
  const resetList = () => { setPages([undefined]); select(); };
  return <section className="min-w-0 space-y-4">
    <h1 className="text-xl font-semibold lg:sr-only">{t("budget.title")}</h1>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <Link className={linkStyle} to="/app/finance">{t("financeOverview.title")}</Link>
      {data?.can_manage && <Button onClick={() => setEditing("create")}>{t("budget.new")}</Button>}
    </div>
    <p className="text-sm text-platforma-subtle">{t("budget.scope")}</p>
    {list.isPending && <LoadingState />}
    {list.isError && <ErrorState error={list.error} onReadRetry={() => list.refetch()} />}
    {data?.state === "setup_required" && <StatusNotice tone="info" title={t("budget.setup")} />}
    {data?.state === "ready" && <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Select label={t("budget.kind")} value={kind ?? ""}
          options={[{ value: "", label: t("budget.allKinds") }, ...budgetKinds.map(value => ({ value, label: t(`budget.${value}`) }))]}
          onChange={event => {
            setKind(budgetKinds.find(value => value === event.target.value));
            resetList();
          }} />
        <Select label={t("branches.branch")} value={branch ?? ""}
          options={[{ value: "", label: t("branches.all") }, ...data.branches.map(item => ({ value: item.id, label: item.name }))]}
          onChange={event => { setBranch(Number(event.target.value) || undefined); resetList(); }} />
      </div>
      {data.items.length === 0 ? <EmptyState title={t("budget.empty")} /> : <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {data.items.map(item => <li key={item.id}>
          <Surface padding="md" className="h-full min-w-0 space-y-1 break-words">
            <p className="text-sm text-platforma-subtle">{t(`budget.${item.kind}`)} · {item.branch_name ?? t("budget.network")}</p>
            <Button variant="secondary" aria-pressed={selected === item.id} className="h-auto whitespace-normal text-start"
              onClick={() => select(item.id)}>{item.title}</Button>
          </Surface>
        </li>)}
      </ul>}
      {(pages.length > 1 || data.next !== null) && <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={pages.length < 2}
          onClick={() => { setPages(pages.slice(0, -1)); select(); }}>{t("pagination.previous")}</Button>
        <Button variant="secondary" disabled={data.next === null}
          onClick={() => { setPages([...pages, data.next ?? undefined]); select(); }}>{t("pagination.next")}</Button>
      </div>}
      {selected !== undefined && detail.isPending && <LoadingState />}
      {detail.isError && <ErrorState error={detail.error} onReadRetry={() => detail.refetch()} />}
      {forecast && <ForecastPanel row={forecast}
        onSelect={version => select(forecast.id, version)}
        onEdit={data.can_manage && forecast.revision === forecast.revisions[0]?.revision ? () => setEditing(forecast) : undefined}
        onExport={() => download.mutate(forecast)} exporting={download.isPending} exportError={download.error}
        onRefresh={() => { void detail.refetch().then(result => { if (!result.error) download.reset(); }); }} />}
      {editing && data.can_manage && <BudgetScenarioEditor business={business} branches={data.branches}
        draft={editing === "create" ? undefined : editing} defaultKind={kind} defaultBranch={branch}
        onClose={() => setEditing(undefined)} onSave={saved => {
          setEditing(undefined);
          setKind(undefined);
          setBranch(undefined);
          setPages([undefined]);
          select(saved);
          void client.invalidateQueries({ queryKey: prefix });
        }} />}
    </>}
  </section>;
}

function ForecastPanel({ row, onSelect, onEdit, onExport, exporting, exportError, onRefresh }: {
  row: Forecast; onSelect: (version: number) => void; onEdit?: () => void; onExport: () => void;
  exporting: boolean; exportError: unknown; onRefresh: () => void;
}) {
  const { t, language } = useI18n();
  const { money } = exactFinanceAmounts(language);
  const date = (value: string) => formatDate(value, "UTC", language);
  const changed = normalizeAppError(exportError).status === 409;
  const actual = row.cash_activity;
  return <Surface as="section" padding="md" className="min-w-0 space-y-4">
    <h2 className="break-words text-lg font-semibold">{row.title}</h2>
    <p className="text-sm text-platforma-subtle">{date(row.starts_on)} – {date(row.ends_on)} · {t("budget.draft")}</p>
    <p className="whitespace-pre-wrap break-words text-sm">{row.assumptions}</p>
    <div className="flex flex-wrap items-end gap-3">
      <Select label={t("budget.revision")} value={row.revision} options={row.revisions.map(item => ({
        value: item.revision, label: t("budget.revisionNumber", { number: item.revision }),
      }))} onChange={event => onSelect(Number(event.target.value))} />
      {onEdit && <Button variant="secondary" onClick={onEdit}>{t("budget.newRevision")}</Button>}
      <Button variant="secondary" isLoading={exporting} disabled={changed} onClick={onExport}>{t("financeCashflow.export")}</Button>
    </div>
    {Boolean(exportError) && (changed
      ? <StatusNotice tone="warning" title={t("financeBalances.changed")}
          action={<Button variant="secondary" onClick={onRefresh}>{t("common.retry")}</Button>} />
      : <ErrorState error={exportError} />)}
    <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {([
        ["receipt", row.forecast_receipts], ["expense", row.forecast_expenses],
        ["net", row.forecast_net], ["closing", row.closing_estimate],
      ] as const).map(([key, amount]) => <div className="min-w-0" key={key}>
        <dt className="text-sm">{t(`budget.${key}`)}</dt>
        <dd className="break-words font-semibold tabular-nums">{amount === null ? t("budget.unknown") : money(amount)}</dd>
      </div>)}
    </dl>
    {row.first_deficit && <StatusNotice tone="warning" title={t("budget.deficit", { date: date(row.first_deficit) })} />}
    {row.opening_estimate === null && <StatusNotice tone="info" title={t("budget.missingOpening")} />}
    <StatusNotice tone="info" title={t("budget.noObligations")} />
    {actual?.state === "ready" ? <section className="space-y-2 border-t border-platforma-border pt-3">
      <h3 className="font-semibold">{t("budget.cashActivity")}</h3>
      <p className="text-sm text-platforma-subtle">{date(actual.start)} – {date(actual.end)}</p>
      <dl className="grid gap-3 sm:grid-cols-3">
        {(["receipts", "refunds", "net"] as const).map(key => <div key={key}>
          <dt className="text-sm">{t(`financeCashflow.${key}`)}</dt>
          <dd className="font-semibold tabular-nums">{money(actual[key])}</dd>
        </div>)}
      </dl>
      {!!actual.days?.length && <details className="border-t border-platforma-border pt-3">
        <summary className="platforma-focus-ring cursor-pointer rounded-control font-medium">{t("budget.cashDays")}</summary>
        <ul className="divide-y divide-platforma-border">{actual.days.map(day => {
          const params = new URLSearchParams({ start: day.day, end: day.day });
          if (row.branch !== null) params.set("branch", String(row.branch));
          return <li key={day.day} className="grid gap-2 py-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <div className="min-w-0">
              <p className="font-medium">{date(day.day)}</p>
              <Link className={linkStyle} to={`/app/finance/cashflow?${params}`}
                aria-label={t("budget.cashDayMovementDate", { date: date(day.day) })}>{t("budget.cashDayMovement", { count: day.count })}</Link>
            </div>
            {(["receipts", "refunds", "net"] as const).map(key => <p className="min-w-0 break-words" key={key}>
              {t(`financeCashflow.${key}`)} · {money(day[key])}
            </p>)}
          </li>;
        })}</ul>
      </details>}
    </section> : <StatusNotice tone="info" title={actual
      ? t(`budget.cashStates.${actual.state}`, { limit: actual.state === "too_many" ? actual.limit : 0 })
      : t("budget.noActuals")} />}
    {!!row.calendar.length && <div className="space-y-2">
      <h3 className="font-semibold">{t("budget.calendar")}</h3>
      <ul className="divide-y divide-platforma-border">{row.calendar.map(day => {
        const entries = row.lines.filter(line => line.day === day.day);
        return <li key={`${row.id}:${row.revision}:${day.day}`} className="py-2 text-sm">
          <details>
            <summary className="platforma-focus-ring cursor-pointer rounded-control">
              <span className="font-medium">{date(day.day)}</span>
              <span className="ms-2 text-platforma-subtle">{t("budget.plannedEntries", { count: entries.length })}</span>
            </summary>
            <ul className="mt-2 space-y-2 border-s border-platforma-border ps-3">
              {entries.map((entry, index) => <li key={index} className="grid gap-1 sm:grid-cols-[minmax(0,1fr)_auto]">
                <p className="min-w-0 break-words">{entry.title}</p>
                <p className="text-platforma-subtle">{t(`budget.${entry.direction}`)} · {money(entry.amount)}</p>
              </li>)}
            </ul>
          </details>
          <div className="mt-2 grid gap-2 sm:grid-cols-3">
            <p>{t("budget.receipt")} · {money(day.receipt)}</p>
            <p>{t("budget.expense")} · {money(day.expense)}</p>
            <p>{t("budget.balance")} · {day.balance === null ? t("budget.unknown") : money(day.balance)}</p>
          </div>
        </li>;
      })}</ul>
    </div>}
  </Surface>;
}
