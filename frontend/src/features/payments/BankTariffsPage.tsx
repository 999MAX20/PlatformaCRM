import { FinanceScreen, FiltersDialog, Records } from "../analytics/finance/FinancePanels";
import { FinanceBranch } from "../analytics/finance/FinanceControls";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { normalizeAppError } from "../../api/appError";
import { bankTariffMethods, bankTariffsApi, type BankTariffMethod, type TariffDraft, type TariffFilter } from "../../api/bankTariffs";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { formatDate, formatMoney } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { useAuth } from "../auth/AuthProvider";
import { CursorButtons } from "../management/StockForms";
import { BankTariffEditor } from "./BankTariffEditor";

export default function BankTariffsPage() {
  const { business, isLoading, error } = useActiveBusiness();
  const { user } = useAuth();
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  return <BankTariffWorkspace key={`${business.id}:${user.id}`} business={business.id} user={user.id} />;
}

function BankTariffWorkspace({ business, user }: { business: Id; user: Id }) {
  const { t, language } = useI18n();
  const [filters, setFilters] = useState<TariffFilter>({});
  const [draft, setDraft] = useState({ bank: "", agreement: "", months: "" });
  const [cursors, setCursors] = useState([0]);
  const [editor, setEditor] = useState<"new" | TariffDraft | null>(null);
  const [history, setHistory] = useState<TariffDraft | null>(null);
  const [estimate, setEstimate] = useState<{ row: TariffDraft; comparison?: TariffDraft } | null>(null);
  const before = cursors.at(-1) || undefined;
  const report = useQuery({ queryKey: ["bank-tariffs", business, user, filters, before],
    queryFn: ({ signal }) => bankTariffsApi.list(business, { ...filters, before, include_export: true }, signal),
    retry: false, gcTime: 0 });
  const download = useMutation({ mutationFn: (revision: string) => bankTariffsApi.download(business, filters, revision) });
  const data = report.error ? undefined : report.data;
  const exportStatus = data?.export;
  const changed = download.error && normalizeAppError(download.error).status === 409;
  const applyFilters = (next: TariffFilter) => {
    download.reset();
    setCursors([0]);
    setFilters(next);
  };
  return <FinanceScreen title={t("bankTariff.title")} busy={report.isFetching} actions={<>
        {exportStatus?.state === "ready" && <Button variant="secondary" isLoading={download.isPending}
          disabled={report.isFetching || Boolean(changed)}
          onClick={() => download.mutate(exportStatus.revision)}>{t("analyticsWorkspace.download")}</Button>}
        {data?.can_manage && <Button onClick={() => setEditor("new")}>{t("bankTariff.add")}</Button>}
  </>}>
    <div className="fin-info"><p>{t("bankTariff.draftScope")}</p>
      <Link className="fin-ctrl" to="/app/finance/settings/integrations">{t("fin.sources")}</Link></div>
    <section className="fin-group">
      <div className="fin-bar"><h2>{t("fin.drafts")}</h2><div className="fin-tools">
        <FinanceBranch value={filters.branch?.toString()} branches={data?.branches ?? []} disabled={download.isPending}
          onApply={value => applyFilters({ ...filters, branch: Number(value) || undefined })} />
      <Select label={t("payments.method")} value={filters.method ?? ""} disabled={download.isPending} options={[{ value: "", label: t("common.all") }, ...bankTariffMethods.map(value => ({
        value, label: t(`bankTariff.method.${value}`),
      }))]} onChange={event => applyFilters({ ...filters, method: (event.target.value || undefined) as BankTariffMethod | undefined })} />
        <FiltersDialog applied={!!(filters.bank || filters.agreement || filters.installment_months)}
          onOpen={() => setDraft({ bank: filters.bank ?? "", agreement: filters.agreement ?? "", months: filters.installment_months?.toString() ?? "" })}
          onReset={() => applyFilters({})} busy={report.isFetching || download.isPending} onApply={() => {
      const next: TariffFilter = {
        ...filters,
        bank: draft.bank.trim() || undefined,
        agreement: draft.agreement.trim() || undefined,
        installment_months: Number(draft.months) || undefined,
      };
      applyFilters(next);
      if (!before && next.bank === filters.bank
        && next.agreement === filters.agreement && next.installment_months === filters.installment_months) void report.refetch();
    }}>
      <Input label={t("bankTariff.installmentMonths")} type="number" min="1" max="32767" step="1" value={draft.months}
        onChange={event => setDraft({ ...draft, months: event.target.value })} />
      <Input label={t("bankTariff.bank")} maxLength={120} value={draft.bank}
        onChange={event => setDraft({ ...draft, bank: event.target.value })} />
      <Input label={t("bankTariff.agreement")} maxLength={120} value={draft.agreement}
        onChange={event => setDraft({ ...draft, agreement: event.target.value })} />
        </FiltersDialog>
      </div></div>
    {report.isPending && <LoadingState />}
    {report.error && <ErrorState error={report.error} onReadRetry={() => report.refetch()} retrying={report.isFetching} />}
    {data && <>
      {exportStatus?.state === "too_many" && <StatusNotice tone="info"
        title={t("financeAccounts.exportLimit", { limit: exportStatus.limit })} />}
      {download.error && (changed ? <StatusNotice tone="warning" title={t("bankTariff.exportChanged")}
        action={<Button variant="secondary" isLoading={report.isFetching} onClick={() => {
          void report.refetch().then(result => { if (!result.error) download.reset(); });
        }}>{t("common.retry")}</Button>} /> : <ErrorState error={download.error} />)}
      {data.items.length === 0 ? <EmptyState title={t("bankTariff.empty")} /> :
        <Records label={t("fin.drafts")} rows={data.items} rowKey={row => row.id} columns={[
          { title: t("bankTariff.bank"), cell: row => <div><strong>{row.bank} · {row.product}</strong>
            <p className="fin-caption-line">{row.agreement} · {row.branch_name || t("branches.all")}</p></div> },
          { title: t("payments.method"), cell: row => <div>{t(`bankTariff.method.${row.method}`)}
            {row.installment_months != null && <p className="fin-caption-line">{t("bankTariff.months", { count: row.installment_months })}</p>}</div> },
          { title: t("kpiRules.starts"), cell: row => formatDate(row.effective_from, "UTC", language) },
          { title: t("fin.conditions"), cell: row => <details><summary className="fin-ctrl">{row.percent} %</summary><DraftTerms row={row} /></details> },
          { title: t("fin.version"), cell: row => <button className="fin-ctrl" onClick={() => setHistory(row)}>
            {t("bankTariff.draft", { revision: row.revision })}</button> },
          { title: t("fin.actions"), width: "22%", cell: row => <div className="fin-tools">
              <Button variant="secondary" onClick={() => setEstimate({ row })}>{t("bankTariff.preview")}</Button>
              <Button variant="ghost" onClick={() => setHistory(row)}>{t("bankTariff.history")}</Button>
              {data.can_manage && <Button variant="ghost" onClick={() => setEditor(row)}>{t("bankTariff.newVersion")}</Button>}
          </div> },
        ]} />}
      <CursorButtons cursors={cursors} next={data.next} previousPage={() => setCursors(current => current.slice(0, -1))}
        nextPage={cursor => setCursors(current => [...current, cursor])} />
    </>}
    </section>
    <div className="fin-tools">
      <Link to="/app/settings#finance-capabilities" className="platforma-focus-ring text-sm underline underline-offset-4">
        {t("settings.section.finance-capabilities")}
      </Link>
    </div>
    {editor && data && <BankTariffEditor business={business} draft={editor === "new" ? null : editor} branches={data.branches}
      onClose={() => setEditor(null)} onSave={() => { setEditor(null); download.reset(); void report.refetch(); }} />}
    {history && <TariffHistory key={history.id} business={business} row={history} onClose={() => setHistory(null)}
      onEstimate={(row, comparison) => { setHistory(null); setEstimate({ row, comparison }); }} />}
    {estimate && <EstimateModal business={business} {...estimate} onClose={() => setEstimate(null)} />}
  </FinanceScreen>;
}

function DraftTerms({ row }: { row: TariffDraft }) {
  const { t, language } = useI18n();
  const start = formatDate(row.effective_from, "UTC", language);
  const amount = (value: string) => formatMoney(value, "KZT", language);
  return <div className="space-y-1 break-words text-sm text-platforma-subtle">
    <p>{t("bankTariff.draft", { revision: row.revision })} · {row.effective_to ? `${start} – ${formatDate(row.effective_to, "UTC", language)}` : start}</p>
    <p>{row.percent}% · {t("bankTariff.fixed_fee")} {amount(row.fixed_fee)} · {t(`bankTariff.${row.rounding}`)}</p>
    {(row.minimum_fee !== null || row.maximum_fee !== null) && <p>
      {row.minimum_fee !== null && <span>{t("bankTariff.minimum_fee")} {amount(row.minimum_fee)} </span>}
      {row.maximum_fee !== null && <span>{t("bankTariff.maximum_fee")} {amount(row.maximum_fee)}</span>}
    </p>}
    <p>{row.evidence}</p>
  </div>;
}

function TariffHistory({ business, row, onClose, onEstimate }: { business: Id; row: TariffDraft;
  onClose: () => void; onEstimate: (draft: TariffDraft, comparison?: TariffDraft) => void }) {
  const { t } = useI18n();
  const [cursors, setCursors] = useState([0]);
  const [selected, setSelected] = useState<TariffDraft[]>([]);
  const before = cursors.at(-1) || undefined;
  const query = useQuery({ queryKey: ["bank-tariff-versions", business, row.id, before],
    queryFn: ({ signal }) => bankTariffsApi.versions(business, row.id, before, signal), retry: false, gcTime: 0 });
  return <Modal open title={t("bankTariff.history")} onClose={onClose}>
    {(selected.length > 0 || (query.data?.items.length ?? 0) > 1) && <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-sm text-platforma-subtle">{selected.length > 0
        ? t("bankTariff.selectedVersions", { versions: selected.map(draft => draft.revision).join(", ") })
        : t("bankTariff.chooseVersions")}</p>
      <Button variant="secondary" disabled={selected.length !== 2} onClick={() => {
        if (selected.length === 2) onEstimate(selected[0], selected[1]);
      }}>{t("bankTariff.compare")}</Button>
    </div>}
    {query.isPending ? <LoadingState /> : query.error ? <ErrorState error={query.error} /> :
      <ul className="divide-y divide-platforma-border">{query.data.items.map(draft => {
        const picked = selected.some(entry => entry.revision === draft.revision);
        return <li key={draft.revision} className="space-y-2 py-3">
          <DraftTerms row={draft} />
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => onEstimate(draft)}>{t("bankTariff.preview")}</Button>
            {(selected.length > 0 || query.data.items.length > 1) && <Button type="button" variant={picked ? "primary" : "ghost"}
              aria-pressed={picked} disabled={!picked && selected.length === 2} onClick={() => setSelected(current =>
                picked ? current.filter(entry => entry.revision !== draft.revision) : [...current, draft])}>
              {t("bankTariff.selectVersion", { revision: draft.revision })}
            </Button>}
          </div>
        </li>;
      })}</ul>}
    <CursorButtons cursors={cursors} next={query.data?.next ?? null} previousPage={() => setCursors(current => current.slice(0, -1))}
      nextPage={cursor => setCursors(current => [...current, cursor])} />
  </Modal>;
}

function EstimateModal({ business, row, comparison, onClose }: { business: Id; row: TariffDraft; comparison?: TariffDraft; onClose: () => void }) {
  const { t, language } = useI18n();
  const [gross, setGross] = useState("");
  const versions = comparison ? [row, comparison] : [row];
  const estimate = useMutation({ mutationFn: () => Promise.all(versions.map(version => bankTariffsApi.estimate(business, version, gross))) });
  const errorRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (estimate.error) errorRef.current?.focus(); }, [estimate.error]);
  return <Modal open title={t(comparison ? "bankTariff.compare" : "bankTariff.preview")} size={comparison ? "lg" : undefined} onClose={onClose}>
    <form className="fin-editor space-y-3" onSubmit={event => { event.preventDefault(); if (!estimate.isPending) estimate.mutate(); }}>
      {comparison ? <p className="break-words font-semibold">{row.bank} · {row.product}</p> :
        <p className="text-sm text-platforma-subtle">{t("bankTariff.draft", { revision: row.revision })}</p>}
      <Input label={t("bankTariff.gross")} required type="number" min="0.01" step="0.01" disabled={estimate.isPending} value={gross}
        onChange={event => { setGross(event.target.value); estimate.reset(); }} />
      <Button type="submit" isLoading={estimate.isPending}>{t("bankTariff.calculate")}</Button>
      {estimate.error && <div ref={errorRef} tabIndex={-1}><ErrorState error={estimate.error} /></div>}
      <div className={comparison ? "grid gap-3 sm:grid-cols-2" : undefined} aria-live="polite">
        {versions.map((version, index) => {
          const result = estimate.data?.[index];
          return <div className={comparison ? "space-y-2 rounded-control bg-surface-muted p-3" : undefined} key={version.revision}>
            {comparison && <DraftTerms row={version} />}
            {result && <dl className="space-y-1">
              {(["gross", "fee", "net"] as const).map(key => <div key={key} className="flex flex-wrap justify-between gap-2">
                <dt>{t(`bankTariff.${key}`)}</dt><dd className="font-semibold tabular-nums">{formatMoney(result[key], result.currency, language)}</dd>
              </div>)}
            </dl>}
          </div>;
        })}
      </div>
    </form>
  </Modal>;
}
