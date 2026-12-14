import { FinanceScreen, Segments } from "../analytics/finance/FinancePanels";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useLocation } from "react-router";

import { kpiPreviewApi, type KpiBasis, type KpiShare } from "../../api/kpiPreview";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Select } from "../../components/ui/Select";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { formatDate, formatMoney } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { useAuth } from "../auth/AuthProvider";
import { KpiAttributionDialog } from "./KpiAttributionDialog";
import { KpiTargetPreview } from "./KpiTargetPreview";

const bases = ["rendered", "allocated"] as const;

export default function KpiPreviewPage() {
  const { business, isLoading, error } = useActiveBusiness();
  const { user } = useAuth();
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  return <KpiPreviewWorkspace key={`${business.id}:${user.id}`} business={business.id} userId={user.id} />;
}

function KpiPreviewWorkspace({ business, userId }: { business: Id; userId: Id }) {
  const { t, language } = useI18n();
  const { state } = useLocation();
  const [basis, setBasis] = useState<KpiBasis>(state?.basis === "allocated" ? "allocated" : "rendered");
  const initialRate = typeof state?.rate === "string" && /^\d{1,3}(\.\d{1,2})?$/.test(state.rate)
    && Number(state.rate) <= 100 ? state.rate : "";
  const [fact, setFact] = useState("");
  const [mode, setMode] = useState<"plan" | "fact">(state?.basis || initialRate ? "fact" : "plan");
  const facts = useQuery({
    queryKey: ["kpi-preview", userId, business, basis],
    queryFn: ({ signal }) => kpiPreviewApi.facts(business, basis, signal), retry: false, gcTime: 0,
  });
  return <FinanceScreen title={t("fin.simulator")} actions={<>
      <Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4" to="/app/analytics?tab=finance">{t("analyticsWorkspace.finance")}</Link>
      {facts.isSuccess && <Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4"
        to="/app/kpi/rules">{t("kpiRules.title")}</Link>}
      {facts.isSuccess && <Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4"
        to="/app/kpi/team">{t("teamKpi.title")}</Link>}
    </>}>
    <Segments label={t("fin.simulator")} options={[{ value: "plan", label: t("fin.byPlan") }, { value: "fact", label: t("fin.byFact") }]}
      value={mode} onChange={setMode} />
    {facts.isPending && <LoadingState />}
    {facts.error && <ErrorState error={facts.error} onReadRetry={() => facts.refetch()} />}
    {facts.isSuccess && <div hidden={mode !== "plan"}><KpiTargetPreview business={business} /></div>}
    <section className="fin-group fin-pad space-y-4" hidden={mode !== "fact"}>
      <p className="text-sm text-platforma-subtle">{t("kpiPreview.scope")}</p>
      <Select label={t("kpiPreview.basis")} value={basis} options={bases.map(value => ({ value, label: t(`kpiPreview.${value}`) }))}
        onChange={event => { setBasis(event.target.value as KpiBasis); setFact(""); }} />
      {facts.isSuccess && (
        facts.data.length === 0 ? <StatusNotice tone="info" title={t("kpiPreview.noFacts")} /> : <Select label={t("kpiPreview.fact")}
          value={fact} onChange={event => setFact(event.target.value)} options={[
            { value: "", label: t("common.select") },
            ...facts.data.map(row => ({ value: String(row.id), label: `${formatDate(row.date, "UTC", language)} · ${row.branch} · ${formatMoney(row.amount, "KZT", language)} · #${row.id}` })),
          ]} />)}
      {fact && !facts.error && <KpiShares key={`${basis}:${fact}`} business={business} userId={userId} basis={basis}
        fact={Number(fact)} initialRate={initialRate} />}
    </section>
  </FinanceScreen>;
}

function KpiShares({ business, userId, basis, fact, initialRate }: {
  business: Id; userId: Id; basis: KpiBasis; fact: Id; initialRate: string;
}) {
  const { t, language } = useI18n();
  const [rate, setRate] = useState(initialRate);
  const [verified, setVerified] = useState(false);
  const [shares, setShares] = useState<KpiShare[]>([{ member: "", percent: "" }]);
  const [attributionOpen, setAttributionOpen] = useState(false);
  const staff = useQuery({
    queryKey: ["kpi-preview-staff", userId, business, basis, fact],
    queryFn: ({ signal }) => kpiPreviewApi.staff(business, basis, fact, signal), retry: false, gcTime: 0,
  });
  const preview = useMutation({
    mutationFn: () => kpiPreviewApi.simulate(business, { basis, event_id: fact, rate,
      shares: shares.filter(row => row.member && row.percent), verified: verified && shares.every(row => row.member && row.percent) }),
  });
  function update(index: number, field: keyof KpiShare, value: string) {
    preview.reset();
    setVerified(false);
    setShares(current => current.map((row, i) => i === index ? { ...row, [field]: value } : row));
  }
  if (staff.isPending) return <LoadingState />;
  if (staff.error) return <ErrorState error={staff.error} onReadRetry={() => staff.refetch()} />;
  const money = (value: string | null) => value == null ? "—" : formatMoney(value, "KZT", language);
  return <><form className="space-y-4 border-t border-platforma-border pt-4" onSubmit={event => { event.preventDefault(); preview.mutate(); }}>
    <Input label={t("kpiPreview.rate")} type="number" min={0} max={100} step="0.01" required value={rate}
      onChange={event => { preview.reset(); setRate(event.target.value); }} />
    <fieldset className="min-w-0 space-y-3">
      <legend className="text-sm font-semibold">{t("kpiPreview.performers")}</legend>
      {shares.map((row, index) => <div key={index} className="grid items-end gap-2 sm:grid-cols-[minmax(0,1fr)_7rem_auto]">
        <Select label={t("kpiPreview.performer")} value={row.member} onChange={event => update(index, "member", event.target.value)}
          options={[{ value: "", label: t("common.select") }, ...staff.data.filter(member => String(member.id) === row.member ||
            !shares.some(share => share.member === String(member.id))).map(member => ({ value: String(member.id), label: member.name }))]} />
        <Input label={t("kpiPreview.share")} type="number" min="0.01" max={100} step="0.01" value={row.percent}
          onChange={event => update(index, "percent", event.target.value)} />
        {shares.length > 1 && <Button type="button" variant="ghost" onClick={() => {
          preview.reset(); setVerified(false); setShares(current => current.filter((_, i) => i !== index));
        }}>{t("kpiPreview.remove")}</Button>}
      </div>)}
      <Button type="button" variant="secondary" disabled={shares.length >= Math.min(20, staff.data.length)} onClick={() => {
        preview.reset(); setVerified(false); setShares(current => [...current, { member: "", percent: "" }]);
      }}>{t("kpiPreview.add")}</Button>
    </fieldset>
    <label className="flex items-start gap-2 text-sm">
      <input type="checkbox" className="platforma-focus-ring mt-0.5 size-5 shrink-0" checked={verified}
        onChange={event => { preview.reset(); setVerified(event.target.checked); }} />
      {t("kpiPreview.verify")}
    </label>
    <div className="flex flex-wrap gap-2">
      <Button type="submit" disabled={!rate} isLoading={preview.isPending}>{t("kpiPreview.simulate")}</Button>
      <Button type="button" variant="secondary" onClick={() => setAttributionOpen(true)}>{t("kpiAttribution.title")}</Button>
    </div>
    {preview.error && <ErrorState error={preview.error} />}
    {preview.data?.state === "review_required" && <StatusNotice tone="warning" title={t(`kpiPreview.${preview.data.review_reason ?? "unconfirmed_shares"}`)} />}
    {preview.data?.state === "ready" && <div className="space-y-2 border-t border-platforma-border pt-3" data-testid="kpi-preview-result">
      <p className="font-medium tabular-nums">{t("kpiPreview.total")} {money(preview.data.total)}</p>
      <ul className="space-y-1 text-sm">{preview.data.rows.map(row => <li key={row.member}>
        {staff.data.find(member => member.id === row.member)?.name || `#${row.member}`}{" "}{money(row.amount)}
      </li>)}</ul>
      <p className="text-sm text-platforma-subtle">{t("kpiPreview.rounding")}</p>
    </div>}
  </form>
    {attributionOpen && <KpiAttributionDialog business={business} basis={basis} event={fact}
      shares={shares} verified={verified} staff={staff.data} onClose={() => setAttributionOpen(false)} />}
  </>;
}
