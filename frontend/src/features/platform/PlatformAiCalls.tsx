import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { outcomes, platformAiApi, surfaces } from "../../api/platformAi";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { Input } from "../../components/ui/Input";
import { Select } from "../../components/ui/Select";
import { LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import { ClinicPager } from "./ClinicReadUI";
import { platformDate, PlatformLoadError, PlatformMetric } from "./PlatformData";

const fields = ["outcome", "surface", "when", "business", "model", "elapsed", "tokens", "version"] as const;
const metrics = ["total", ...outcomes, "tokens"] as const;

export function PlatformAiCalls() {
  const { t, language } = useI18n();
  const [days, setDays] = useState("7");
  const [surface, setSurface] = useState("");
  const [outcome, setOutcome] = useState("");
  const [businessInput, setBusinessInput] = useState("");
  const [business, setBusiness] = useState("");
  const [page, setPage] = useState(1);
  const filters = { days, page, ...(surface && { surface }), ...(outcome && { outcome }), ...(business && { business }) };
  const query = useQuery({ queryKey: ["platform-ai-calls", filters], queryFn: () => platformAiApi.calls(filters) });
  const all = { value: "", label: t("platformAi.all") };

  return <div className="space-y-4">
    <Card padding="md" className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div><h2 className="text-lg font-semibold">{t("platformAi.calls")}</h2>
          <p className="mt-1 text-sm text-platforma-subtle">{t("platformAi.callsHelp")}</p></div>
        <Button variant="secondary" isLoading={query.isFetching} onClick={() => void query.refetch()}>{t("common.refresh")}</Button>
      </div>
      <div className="grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Select label={t("platformAi.period")} value={days} options={[1, 7, 30].map(value => ({ value, label: t(`platformAi.days.${value}`) }))}
          onChange={event => { setDays(event.target.value); setPage(1); }} />
        <Select label={t("platformAi.surface")} value={surface} options={[all, ...surfaces.map(value => ({ value, label: t(`platformAi.${value}`) }))]}
          onChange={event => { setSurface(event.target.value); setPage(1); }} />
        <Select label={t("platformAi.outcome")} value={outcome} options={[all, ...outcomes.map(value => ({ value, label: t(`platformAi.${value}`) }))]}
          onChange={event => { setOutcome(event.target.value); setPage(1); }} />
        <form className="flex items-end gap-2" onSubmit={event => { event.preventDefault(); setBusiness(businessInput); setPage(1); }}>
          <div className="min-w-0 flex-1"><Input label={t("platformAi.business")} inputMode="numeric" pattern="[1-9][0-9]*" maxLength={18}
            value={businessInput} onChange={event => setBusinessInput(event.target.value)} /></div>
          <Button type="submit" variant="secondary">{t("platformAi.filter")}</Button>
        </form>
      </div>
    </Card>
    {query.isPending ? <LoadingState /> : query.isError ? <PlatformLoadError error={query.error} message={t("platformAi.loadFailed")}
      onRetry={() => void query.refetch()} /> : <>
      <Card><dl className="grid grid-cols-2 gap-2 p-2 sm:grid-cols-3 lg:grid-cols-6">
        {metrics.map(metric => <PlatformMetric key={metric} label={t(`platformAi.${metric}`)} value={query.data.summary[metric]} />)}
      </dl></Card>
      <Card>
        {query.data.results.length === 0 ? <p className="p-4 text-sm text-platforma-subtle">{t("platformAi.empty")}</p> : <>
          <div className="platforma-focus-ring overflow-x-auto" role="region" aria-label={t("platformAi.calls")} tabIndex={0}>
            <table className="w-full min-w-[800px] text-left text-sm">
              <thead className="border-b border-platforma-border bg-surface-muted text-platforma-subtle"><tr>{fields.map(field =>
                <th key={field} scope="col" className="px-3 py-2 font-medium">{t(`platformAi.${field}`)}</th>)}</tr></thead>
              <tbody className="divide-y divide-platforma-border">{query.data.results.map(row => <tr key={row.id} className="align-top">
                <td className="px-3 py-2">{t(`platformAi.${row.outcome}`)}{row.error_code && <code className="block break-all text-xs text-platforma-danger">{row.error_code}</code>}</td>
                <td className="px-3 py-2">{t(`platformAi.${row.surface}`)}<span className="block break-all text-xs text-platforma-subtle">{row.operation}</span></td>
                <td className="px-3 py-2 whitespace-nowrap"><time dateTime={row.created_at}>{platformDate(row.created_at, language)}</time></td>
                <td className="px-3 py-2">#{row.business_id}</td>
                <td className="px-3 py-2"><span className="block break-all">{row.model || "—"}</span><span className="text-xs text-platforma-subtle">{row.provider}</span></td>
                <td className="px-3 py-2 tabular-nums">{row.elapsed_ms}</td>
                <td className="px-3 py-2 tabular-nums">{row.tokens}</td>
                <td className="px-3 py-2 tabular-nums">{row.policy_revision ?? "—"}</td>
              </tr>)}</tbody>
            </table>
          </div>
          <ClinicPager page={query.data.page} count={query.data.count} size={25} change={setPage} />
        </>}
      </Card>
    </>}
  </div>;
}
