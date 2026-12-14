import { FinanceScreen, FinanceSearch, FiltersDialog, Records } from "../analytics/finance/FinancePanels";
import { FinanceBranch } from "../analytics/finance/FinanceControls";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Link } from "react-router";

import { normalizeAppError } from "../../api/appError";
import { branchesApi } from "../../api/branches";
import type { KpiBasis } from "../../api/kpiPreview";
import { kpiRulesApi, type KpiDraftContents, type KpiDraftFilters, type KpiRuleDraft } from "../../api/kpiRules";
import { teamApi } from "../../api/team";
import { Button } from "../../components/ui/Button";
import { isCalendarDate } from "../../components/ui/DateRangePicker";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { Textarea } from "../../components/ui/Textarea";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { dateInTimeZone, formatDate } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Business, Id } from "../../types";
import { useAuth } from "../auth/AuthProvider";
import { FormShell } from "../management/FormShell";

const linkStyle = "platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4";
const bases = ["rendered", "allocated"] as const;

export default function KpiRulesPage() {
  const { business, isLoading, error } = useActiveBusiness();
  const { user } = useAuth();
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  return <RulesWorkspace key={`${business.id}:${user.id}`} business={business} user={user.id} />;
}

function RulesWorkspace({ business, user }: { business: Business; user: Id }) {
  const { t, language } = useI18n();
  const [editor, setEditor] = useState<KpiRuleDraft | "new" | null>(null);
  const [history, setHistory] = useState<KpiRuleDraft | null>(null);
  const [overlap, setOverlap] = useState<KpiRuleDraft | null>(null);
  const [cursors, setCursors] = useState<(number | undefined)[]>([undefined]);
  const [filters, setFilters] = useState<KpiDraftFilters>({});
  const query = useQuery({
    queryKey: ["kpi-rule-drafts", business.id, user, filters, cursors.at(-1)],
    queryFn: ({ signal }) => kpiRulesApi.list(business.id, filters, cursors.at(-1), signal),
    retry: false, gcTime: 0,
  });
  const downloads = useMutation({ mutationFn: (revision: string) => kpiRulesApi.downloadDrafts(business.id, filters, revision) });
  const exportState = query.data?.export;
  const changed = normalizeAppError(downloads.error).status === 409;
  const branches = useQuery({
    queryKey: ["kpi-rule-filter-branches", business.id, user],
    queryFn: () => branchesApi.listAll({ business: business.id }),
    enabled: query.isSuccess || Boolean(filters.branch), retry: false, gcTime: 0,
  });
  const members = useQuery({
    queryKey: ["kpi-rule-filter-members", business.id, user],
    queryFn: () => teamApi.allMembers(business.id),
    enabled: query.isSuccess || Boolean(filters.performer), retry: false, gcTime: 0,
  });
  const [draftFilters, setDraftFilters] = useState(filters);
  const [search, setSearch] = useState("");
  const entries = query.data?.items.filter(item => [item.name, item.performer_name, item.branch_name]
    .join(" ").toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())) ?? [];
  function apply(next: KpiDraftFilters) {
    setFilters(next);
    setCursors([undefined]);
    downloads.reset();
  }
  function updateFilter<K extends keyof KpiDraftFilters>(field: K, value: KpiDraftFilters[K]) {
    setDraftFilters(current => ({ ...current, [field]: value }));
  }
  return <FinanceScreen title={t("fin.rules")} testId="kpi-rule-drafts" busy={query.isFetching} actions={<>
        {exportState?.state === "ready" && <Button variant="secondary" isLoading={downloads.isPending}
          disabled={query.isFetching || changed} onClick={() => downloads.mutate(exportState.revision)}>
          {t("analyticsWorkspace.download")}
        </Button>}
        {query.isSuccess && <Button onClick={() => setEditor("new")}>{t("kpiRules.create")}</Button>}
  </>}>
    <div className="fin-info"><p>{t("kpiRules.scope")}</p>
      <Link className={linkStyle} to="/app/finance/kpi-preview">{t("kpiPreview.title")}</Link>
    </div>
    <section className="fin-group">
      <div className="fin-bar"><h2>{t("fin.drafts")}</h2><div className="fin-tools">
        <FinanceSearch label={t("fin.pageFind")} value={search} onChange={setSearch} />
        <FinanceBranch branches={branches.data ?? []} value={filters.branch?.toString()} disabled={!branches.data || downloads.isPending}
          onApply={value => apply({ ...filters, branch: Number(value) || undefined })} />
        <FiltersDialog applied={!!(filters.basis || filters.effective_on || filters.performer)} busy={downloads.isPending}
          onOpen={() => setDraftFilters(filters)} onApply={() => apply(draftFilters)} onReset={() => apply({})}>
      <Select label={t("kpiPreview.basis")} value={draftFilters.basis ?? ""} disabled={downloads.isPending}
        options={[{value: "", label: t("common.all")}, ...bases.map(value => ({value, label: t(`kpiPreview.${value}`)}))]}
        onChange={event => updateFilter("basis", (event.target.value || undefined) as KpiBasis | undefined)} />
      <Input type="date" label={t("kpiRules.effectiveDate")} value={draftFilters.effective_on ?? ""} disabled={downloads.isPending}
        onChange={event => {
          const value = event.target.value;
          if (!value || isCalendarDate(value)) updateFilter("effective_on", value || undefined);
        }} />
      <Select label={t("kpiPreview.performer")} value={draftFilters.performer ?? ""}
        disabled={downloads.isPending || !members.data}
        options={[{value: "", label: t("common.all")}, ...(members.data ?? []).map(member => ({
          value: member.id, label: member.user.full_name ? `${member.user.full_name} · № ${member.id}` : `№ ${member.id}`,
        }))]} onChange={event => updateFilter("performer", event.target.value ? Number(event.target.value) : undefined)} />
        </FiltersDialog>
      </div></div>
    {branches.error && <ErrorState inFlow error={branches.error} onReadRetry={() => branches.refetch()} />}
    {members.error && <ErrorState inFlow error={members.error} onReadRetry={() => members.refetch()} />}
    {exportState?.state === "too_many" && <StatusNotice tone="info" title={t("financeAccounts.exportLimit", { limit: exportState.limit })} />}
    {downloads.error && (changed ? <StatusNotice tone="warning" title={t("kpiRules.exportChanged")}
      action={<Button variant="secondary" isLoading={query.isFetching} onClick={() => {
        void query.refetch().then(result => { if (!result.error) downloads.reset(); });
      }}>{t("common.retry")}</Button>} /> : <ErrorState inFlow error={downloads.error} />)}
    {query.isPending ? <LoadingState /> : query.error ? <ErrorState error={query.error} onReadRetry={() => query.refetch()} /> :
      !entries.length ? <EmptyState title={t(search.trim() ? "common.noResults" : "kpiRules.empty")} /> :
      <Records rows={entries} label={t("fin.drafts")} rowKey={row => row.rule} columns={[
        { title: t("kpiRules.name"), cell: row => <div><strong>{row.name}</strong>
          <p className="fin-caption-line">{row.performer ? (row.performer_name || "") + " · № " + row.performer : t("kpiRules.allPerformers")}</p></div> },
        { title: t("kpiPreview.basis"), cell: row => <div>{t(`kpiPreview.${row.basis}`)}
          <p className="fin-caption-line">{row.branch_name || t("branches.all")}</p></div> },
        { title: t("fin.conditions"), cell: row => <div>{formatDate(row.starts_on, "UTC", language)} – {row.ends_on ? formatDate(row.ends_on, "UTC", language) : t("kpiRules.noEnd")}
          <p className="fin-caption-line">{row.reason}</p></div> },
        { title: t("kpiPreview.rate"), numeric: true, cell: row => new Intl.NumberFormat(language).format(Number(row.rate)) + " %" },
        { title: t("fin.version"), cell: row => <button className="fin-ctrl" onClick={() => setHistory(row)}>{t("kpiRules.version", { number: row.version })}</button> },
        { title: t("fin.actions"), width: "21%", cell: draft => <div>
          <DraftAccrualLink draft={draft} />
          <details><summary className="fin-ctrl">{t("fin.more")}</summary>
            <div className="fin-tools">
            <Button variant="secondary" onClick={() => setEditor(draft)}>{t("kpiRules.newVersion")}</Button>
            <Button variant="ghost" onClick={() => setHistory(draft)}>{t("kpiRules.history")}</Button>
            <Button variant="ghost" onClick={() => setOverlap(draft)}>{t("kpiRules.checkOverlap")}</Button>
            <Link to="/app/finance/kpi-preview" state={{ basis: draft.basis, rate: draft.rate }} className={linkStyle}>
              {t("kpiRules.preview")}
            </Link>
            </div>
          </details>
        </div> },
      ]} />}
    <CursorControls cursors={cursors} next={query.data?.next}
      update={setCursors} />
    </section>
    {editor && <DraftEditor business={business} user={user} draft={editor === "new" ? null : editor}
      onClose={() => setEditor(null)} />}
    {history && <DraftHistory draft={history} business={business.id} user={user} onClose={() => setHistory(null)} />}
    {overlap && <DraftOverlaps draft={overlap} business={business.id} user={user} onClose={() => setOverlap(null)} />}
  </FinanceScreen>;
}

function CursorControls({ cursors, next, update }: {
  cursors: (number | undefined)[]; next?: number | null; update: (value: (number | undefined)[]) => void;
}) {
  const { t } = useI18n();
  if (cursors.length < 2 && !next) return null;
  return <div className="flex flex-wrap gap-2">
    <Button variant="secondary" disabled={cursors.length < 2}
      onClick={() => update(cursors.slice(0, -1))}>{t("pagination.previous")}</Button>
    <Button variant="secondary" disabled={!next} onClick={() => { if (next) update([...cursors, next]); }}>
      {t("pagination.next")}
    </Button>
  </div>;
}

function DraftTerms({ draft }: { draft: KpiRuleDraft }) {
  const { t, language } = useI18n();
  const date = (value: string) => formatDate(value, "UTC", language);
  return <div className="space-y-1 break-words text-sm text-platforma-subtle">
    <p>{t("kpiRules.version", { number: draft.version })} · {t(`kpiPreview.${draft.basis}`)} · {
      new Intl.NumberFormat(language).format(Number(draft.rate))} %</p>
    <p>{date(draft.starts_on)} – {draft.ends_on ? date(draft.ends_on) : t("kpiRules.noEnd")}</p>
    <p>{draft.branch_name || t("branches.all")} · {draft.performer ? (draft.performer_name || "") + " · № " + draft.performer : t("kpiRules.allPerformers")}</p>
    <p>{draft.reason}</p>
  </div>;
}

function DraftAccrualLink({ draft }: { draft: KpiRuleDraft }) {
  const { t } = useI18n();
  return <Link to={`/app/kpi/accruals?rule=${draft.rule}&version=${draft.version}`} className={linkStyle}>
    {t("kpiAccruals.open")}
  </Link>;
}

function DraftHistory({ draft, business, user, onClose }: { draft: KpiRuleDraft; business: Id; user: Id; onClose: () => void }) {
  const { t } = useI18n();
  const [cursors, setCursors] = useState<(number | undefined)[]>([undefined]);
  const versions = useQuery({
    queryKey: ["kpi-rule-drafts", business, user, draft.rule, cursors.at(-1)],
    queryFn: ({ signal }) => kpiRulesApi.versions(business, draft.rule, cursors.at(-1), signal),
    retry: false, gcTime: 0,
  });
  return <Modal title={`${t("kpiRules.history")} · ${draft.name}`} open onClose={onClose}>
    {versions.isPending ? <LoadingState /> : versions.error ? <ErrorState error={versions.error} /> : <>
      <ul className="divide-y divide-platforma-border">
        {versions.data.items.map(version => <li key={version.version} className="py-3">
          <DraftTerms draft={version} />
          <DraftAccrualLink draft={version} />
        </li>)}
      </ul>
      <CursorControls cursors={cursors} next={versions.data.next} update={setCursors} />
    </>}
  </Modal>;
}

function DraftOverlaps({ draft, business, user, onClose }: { draft: KpiRuleDraft; business: Id; user: Id; onClose: () => void }) {
  const { t } = useI18n();
  const result = useQuery({
    queryKey: ["kpi-rule-overlaps", business, user, draft.rule, draft.version],
    queryFn: ({ signal }) => kpiRulesApi.overlaps(business, draft.rule, draft.version, signal),
    retry: false, gcTime: 0,
  });
  return <Modal title={t("kpiRules.checkOverlap")} open onClose={onClose}>
    <div className="space-y-3">
      <p className="break-words font-semibold">{draft.name} · {t("kpiRules.version", { number: draft.version })}</p>
      <p className="text-sm text-platforma-subtle">{t("kpiRules.overlapScope")}</p>
      {result.isPending ? <LoadingState /> : result.error
        ? <ErrorState error={result.error} onReadRetry={() => result.refetch()} /> : result.data.state === "unavailable_scope"
          ? <StatusNotice tone="warning" title={t("kpiRules.overlapUnavailable")} /> : result.data.items.length === 0
            ? <StatusNotice tone="info" title={t("kpiRules.noOverlaps")} /> : <>
              <StatusNotice tone="warning" title={t("kpiRules.overlapsFound")} />
              {result.data.truncated && <p className="text-sm text-platforma-subtle">{t("kpiRules.overlapsTruncated")}</p>}
              <ul className="divide-y divide-platforma-border">
                {result.data.items.map(item => <li key={item.rule} className="space-y-1 py-3">
                  <p className="break-words font-semibold">{item.name}</p>
                  <DraftTerms draft={item} />
                </li>)}
              </ul>
            </>}
    </div>
  </Modal>;
}

function DraftEditor({ business, user, draft, onClose }: {
  business: Business; user: Id; draft: KpiRuleDraft | null; onClose: () => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(draft?.name ?? "");
  const [fields, setFields] = useState<KpiDraftContents>(() => ({
    basis: draft?.basis ?? "rendered", rate: draft?.rate ?? "",
    starts_on: draft?.starts_on ?? dateInTimeZone(new Date(), business.timezone), ends_on: draft?.ends_on ?? null,
    branch: draft?.branch ?? null, performer: draft?.performer ?? null, reason: "",
  }));
  const lastSubmission = useRef<{ payload: string; key: string } | null>(null);
  const lookups = useQuery({
    queryKey: ["kpi-rule-form-options", business.id, user],
    queryFn: async () => {
      const [locations, members] = await Promise.all([branchesApi.listAll({ business: business.id }), teamApi.allMembers(business.id)]);
      return {
        locations: locations.filter(branch => branch.is_active && !branch.archived_at),
        members: members.filter(member => member.is_active),
      };
    },
    retry: false, gcTime: 0,
  });
  const validRate = /^\d{1,3}(\.\d{1,2})?$/.test(fields.rate) && Number(fields.rate) <= 100;
  const validDate = isCalendarDate(fields.starts_on) &&
    (!fields.ends_on || isCalendarDate(fields.ends_on) && fields.ends_on >= fields.starts_on);
  const validScope = (fields.branch === null || lookups.data?.locations.some(item => item.id === fields.branch))
    && (fields.performer === null || lookups.data?.members.some(item => item.id === fields.performer));
  const save = () => {
    const contents = { ...fields, reason: fields.reason.trim() };
    const command = draft ? { rule: draft.rule, expected_version: draft.version } : { name: name.trim() };
    const payload = JSON.stringify({ contents, command });
    if (lastSubmission.current?.payload !== payload) lastSubmission.current = { payload, key: crypto.randomUUID() };
    return kpiRulesApi.save(business.id, contents, command, lastSubmission.current.key);
  };
  return <FormShell title={t(draft ? "kpiRules.newVersion" : "kpiRules.create")} onClose={onClose} save={save}
    submitLabel={t("kpiRules.save")} queryKeys={["kpi-rule-drafts"]}
    canSubmit={lookups.isSuccess && !!name.trim() && !!fields.reason.trim() && validRate && validDate && Boolean(validScope)}>
    {!draft && <Input label={t("kpiRules.name")} required maxLength={150} value={name} onChange={e => setName(e.target.value)} />}
    <div className="grid gap-3 sm:grid-cols-2">
      <Select label={t("kpiPreview.basis")} value={fields.basis}
        options={bases.map(value => ({ value, label: t(`kpiPreview.${value}`) }))}
        onChange={e => setFields({ ...fields, basis: e.target.value as KpiBasis })} />
      <Input label={t("kpiPreview.rate")} type="number" min="0" max="100" step="0.01" required value={fields.rate}
        onChange={e => setFields({ ...fields, rate: e.target.value })} />
      <Input label={t("kpiRules.starts")} type="date" required value={fields.starts_on}
        onChange={e => setFields({ ...fields, starts_on: e.target.value })} />
      <Input label={t("kpiRules.ends")} type="date" min={fields.starts_on} value={fields.ends_on ?? ""}
        onChange={e => setFields({ ...fields, ends_on: e.target.value || null })} />
    </div>
    {lookups.isPending ? <LoadingState /> : lookups.error ? <ErrorState error={lookups.error} onReadRetry={() => lookups.refetch()} /> :
      <div className="grid gap-3 sm:grid-cols-2">
        <Select label={t("financeReconciliation.branch")} value={fields.branch ?? ""}
          options={[{ value: "", label: t("branches.all") }, ...lookups.data.locations.map(item => ({ value: item.id, label: item.name }))]}
          onChange={e => setFields({ ...fields, branch: e.target.value ? Number(e.target.value) : null })} />
        <Select label={t("kpiPreview.performer")} value={fields.performer ?? ""}
          options={[{ value: "", label: t("kpiRules.allPerformers") }, ...lookups.data.members.map(item => ({
            value: item.id, label: item.user.full_name || `#${item.id}`,
          }))]}
          onChange={e => setFields({ ...fields, performer: e.target.value ? Number(e.target.value) : null })} />
      </div>}
    <Textarea label={t("kpiRules.reason")} required maxLength={300} value={fields.reason}
      onChange={e => setFields({ ...fields, reason: e.target.value })} />
  </FormShell>;
}
