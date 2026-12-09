import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { normalizeAppError } from "../../api/appError";
import { audiences, loyaltyProgramsApi, type Audience, type LoyaltyDraft, type LoyaltyExpiry, type LoyaltyTerms } from "../../api/loyaltyPrograms";
import { usePageHeader } from "../../components/layout/PageHeaderContext";
import { Button } from "../../components/ui/Button";
import { Surface } from "../../components/ui/Card";
import { DateRangePicker } from "../../components/ui/DateRangePicker";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { dateInTimeZone, formatDate } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Business, Id } from "../../types";
import { useAuth } from "../auth/AuthProvider";
import { LoyaltyExpiryPreview } from "./LoyaltyExpiryPreview";

const linkStyle = "platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4";
const audienceLabels = { b2c: "B2C", b2b: "B2B", b2b2c: "B2B2C" };
const amountPattern = "[0-9]{1,12}([.,][0-9]{1,2})?";

export default function LoyaltyProgramsPage() {
  const { business, isLoading, error } = useActiveBusiness();
  const { user } = useAuth();
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  return <LoyaltyWorkspace business={business} user={user.id} key={`${business.id}:${user.id}`} />;
}

function LoyaltyWorkspace({ business, user }: { business: Business; user: Id }) {
  const { t } = useI18n();
  const { setPageHeader } = usePageHeader();
  const [audience, setAudience] = useState<Audience>();
  const [period, setPeriod] = useState({ from: "", to: "" });
  const [cursors, setCursors] = useState<(Id | undefined)[]>([undefined]);
  const [editor, setEditor] = useState<LoyaltyDraft | "new">();
  const [details, setDetails] = useState<LoyaltyDraft>();
  const before = cursors.at(-1);
  const filters = { audience, start: period.from || undefined, end: period.to || undefined };
  const report = useQuery({ queryKey: ["loyalty-programs", business.id, user, filters, before],
    queryFn: ({ signal }) => loyaltyProgramsApi.list(business.id, filters, before, signal), retry: false, gcTime: 0,
    placeholderData: keepPreviousData });
  const data = !report.error && !report.isPlaceholderData ? report.data : undefined;
  const download = useMutation({ mutationFn: (revision: string) => loyaltyProgramsApi.download(business.id, filters, revision) });
  const exportStatus = data?.export;
  const changed = download.error && normalizeAppError(download.error).status === 409;
  useEffect(() => {
    setPageHeader({ title: t("loyaltyPrograms.title") });
    return () => setPageHeader(null);
  }, [setPageHeader, t]);
  return <section className="min-w-0 space-y-4">
    <h1 className="text-xl font-semibold lg:sr-only">{t("loyaltyPrograms.title")}</h1>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <Link to="/app/settings#business-profile" className={linkStyle}>{t("settings.section.business-profile")}</Link>
      <div className="flex flex-wrap items-center gap-2">
        {exportStatus?.state === "ready" && <Button variant="secondary" isLoading={download.isPending}
          disabled={report.isFetching || Boolean(changed)}
          onClick={() => download.mutate(exportStatus.revision)}>{t("analyticsWorkspace.download")}</Button>}
        {data?.can_edit && <Button onClick={() => setEditor("new")}>{t("loyaltyPrograms.create")}</Button>}
      </div>
    </div>
    <p className="text-sm text-platforma-subtle">{t("loyaltyPrograms.scope")}</p>
    <div className="grid max-w-3xl items-end gap-3 sm:grid-cols-2">
      <Select label={t("loyaltyPrograms.audience")} value={audience ?? ""} disabled={download.isPending}
        options={[{ value: "", label: t("common.all") }, ...audiences.map(value => ({ value, label: audienceLabels[value] }))]}
        onChange={event => {
          setAudience((event.target.value || undefined) as Audience | undefined);
          setCursors([undefined]);
          download.reset();
        }} />
      <DateRangePicker label={t("loyaltyPrograms.plannedPeriod")} today={dateInTimeZone(new Date(), business.timezone)}
        value={period} disabled={download.isPending} allowOpenEnded
        onChange={value => { setPeriod(value); setCursors([undefined]); download.reset(); }} />
    </div>
    {report.isFetching && !data && <LoadingState />}
    {report.error && <ErrorState error={report.error} onReadRetry={() => report.refetch()} retrying={report.isFetching} />}
    {data && <>
      {exportStatus?.state === "too_many" && <StatusNotice tone="info"
        title={t("financeAccounts.exportLimit", { limit: exportStatus.limit })} />}
      {download.error && (changed ? <StatusNotice tone="warning" title={t("loyaltyPrograms.exportChanged")}
        action={<Button variant="secondary" isLoading={report.isFetching} onClick={() => {
          void report.refetch().then(result => { if (!result.error) download.reset(); });
        }}>{t("common.retry")}</Button>} /> : <ErrorState error={download.error} />)}
      {data.items.length === 0 ? <EmptyState title={t("loyaltyPrograms.empty")} /> :
        <ul className="space-y-3">{data.items.map(draft => <li key={draft.id}>
          <Surface padding="md" className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
            <div className="min-w-0 break-words">
              <h2 className="font-semibold">{draft.name}</h2>
              <p className="text-sm text-platforma-subtle">{audienceLabels[draft.audience]} · {t("loyaltyPrograms.draft")} · {t("loyaltyPrograms.version", { revision: draft.revision })}</p>
              <DraftSummary draft={draft} />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => setDetails(draft)}>{t("loyaltyPrograms.details")}</Button>
              {data.can_edit && <Button variant="secondary" onClick={() => setEditor(draft)}>{t("loyaltyPrograms.revise")}</Button>}
              {draft.audience === "b2c" && data.can_open_customer_accounts && <Link className={linkStyle}
                to={`/app/loyalty/accounts?program=${draft.id}`}>{t("loyaltyAccounts.title")}</Link>}
              {draft.audience === "b2b" && data.can_open_company_accounts && <Link className={linkStyle}
                to={`/app/loyalty/accounts?audience=b2b&program=${draft.id}`}>{t("loyaltyAccounts.companyTitle")}</Link>}
            </div>
          </Surface>
        </li>)}</ul>}
      {(cursors.length > 1 || data.next) && <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={cursors.length < 2} onClick={() => setCursors(current => current.slice(0, -1))}>{t("pagination.previous")}</Button>
        <Button variant="secondary" disabled={!data.next} onClick={() => setCursors(current => [...current, data.next ?? undefined])}>{t("pagination.next")}</Button>
      </div>}
      {editor && data.can_edit && <DraftEditor business={business.id} initial={editor === "new" ? undefined : editor}
        canConfigureExpiry={data.can_configure_expiry === true}
        onClose={() => setEditor(undefined)} onSave={row => {
          setEditor(undefined);
          setAudience(row.audience);
          setPeriod({ from: "", to: "" });
          setCursors([undefined]);
          download.reset();
          void report.refetch();
        }} />}
      {details && <DraftHistory business={business} user={user} draft={details} currency={data.currency} onClose={() => setDetails(undefined)} />}
    </>}
  </section>;
}

function DraftSummary({ draft }: { draft: LoyaltyDraft }) {
  const { t, language } = useI18n();
  const format = (day: string | null) => day ? formatDate(day, "UTC", language) : "—";
  return <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
    <span>{t(`loyaltyPrograms.${draft.method}Value`, { value: draft.value })}</span>
    {(draft.starts_on || draft.ends_on) && <span>{format(draft.starts_on)} – {format(draft.ends_on)}</span>}
    <span>{t("loyaltyPrograms.budget", { value: draft.budget_points ?? "—" })}</span>
    {draft.expiry?.mode === "days" && <span>{t("loyaltyExpiry.duration", { days: draft.expiry.days })}</span>}
    {draft.expiry?.mode === "never" && <span>{t("loyaltyExpiry.never")}</span>}
  </div>;
}

function DraftEditor({ business, initial, canConfigureExpiry, onClose, onSave }: {
  business: Id; initial?: LoyaltyDraft; canConfigureExpiry: boolean; onClose: () => void; onSave: (row: LoyaltyDraft) => void;
}) {
  const { t } = useI18n();
  const [audience, setAudience] = useState<Audience | "">(initial?.audience ?? "");
  const [terms, setTerms] = useState<LoyaltyTerms>(initial ?? {
    name: "", method: "fixed", value: "", starts_on: null, ends_on: null, budget_points: null, evidence: "",
  });
  const [expiryMode, setExpiryMode] = useState<LoyaltyExpiry["mode"] | "">(initial?.expiry?.mode ?? "");
  const [expiryDays, setExpiryDays] = useState(initial?.expiry?.days?.toString() ?? "");
  const expiry: LoyaltyExpiry | null = expiryMode === "never" ? { mode: "never", days: null } :
    expiryMode === "days" ? { mode: "days", days: Number(expiryDays) } : null;
  const attempt = useRef<{ payload: string; key: string }>(null);
  const save = useMutation({
    mutationFn: (target: Audience) => {
      const { name, method, starts_on, ends_on, evidence } = terms;
      const body = { name, method, starts_on, ends_on, evidence, value: terms.value.replace(",", "."),
        budget_points: terms.budget_points?.replace(",", ".") || null, ...(canConfigureExpiry ? { expiry } : {}) };
      const payload = JSON.stringify({ target, ...body });
      if (attempt.current?.payload !== payload) attempt.current = { payload, key: crypto.randomUUID() };
      return initial ? loyaltyProgramsApi.revise(business, initial, body, attempt.current.key)
        : loyaltyProgramsApi.create(business, target, body, attempt.current.key);
    }, onSuccess: onSave,
  });
  const close = () => { if (!save.isPending) onClose(); };
  const valid = Boolean(audience) && !(terms.starts_on && terms.ends_on && terms.starts_on > terms.ends_on) &&
    (!canConfigureExpiry || expiry?.mode !== "days" || (Number.isInteger(expiry.days) && expiry.days >= 1 && expiry.days <= 3652058));
  return <Modal open title={t(initial ? "loyaltyPrograms.revise" : "loyaltyPrograms.create")} onClose={close}>
    <form className="space-y-3" onSubmit={event => {
      event.preventDefault(); if (audience && valid && !save.isPending) save.mutate(audience);
    }}>
      <fieldset disabled={save.isPending} className="space-y-3">
        <Input required label={t("management.name")} value={terms.name} maxLength={120}
          onChange={event => setTerms({ ...terms, name: event.target.value })} />
        <Select label={t("loyaltyPrograms.audience")} value={audience} disabled={Boolean(initial)}
          options={[{ value: "", label: t("loyaltyPrograms.selectAudience") }, ...audiences.map(value => ({ value, label: audienceLabels[value] }))]}
          onChange={event => setAudience(event.target.value as Audience | "")} />
        <Select label={t("loyaltyPrograms.rule")} value={terms.method} options={(["fixed", "percent"] as const).map(value => ({
          value, label: t(`loyaltyPrograms.${value}`),
        }))} onChange={event => setTerms({ ...terms, method: event.target.value as LoyaltyTerms["method"] })} />
        <Input required inputMode="decimal" pattern={amountPattern} value={terms.value} label={t(`loyaltyPrograms.${terms.method}`)}
          onChange={event => setTerms({ ...terms, value: event.target.value })} />
        <Input inputMode="decimal" pattern={amountPattern} value={terms.budget_points ?? ""} label={t("loyaltyPrograms.budgetInput")}
          onChange={event => setTerms({ ...terms, budget_points: event.target.value || null })} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Input type="date" label={t("kpiRules.starts")} max={terms.ends_on ?? undefined} value={terms.starts_on ?? ""}
            onChange={event => setTerms({ ...terms, starts_on: event.target.value || null })} />
          <Input type="date" label={t("kpiRules.ends")} min={terms.starts_on ?? undefined} value={terms.ends_on ?? ""}
            onChange={event => setTerms({ ...terms, ends_on: event.target.value || null })} />
        </div>
        {canConfigureExpiry && <div className="grid gap-3 sm:grid-cols-2">
          <Select label={t("loyaltyExpiry.label")} value={expiryMode}
            options={[{ value: "", label: t("loyaltyExpiry.unspecified") },
              { value: "days", label: t("loyaltyExpiry.afterDays") }, { value: "never", label: t("loyaltyExpiry.never") }]}
            onChange={event => {
              setExpiryMode(event.target.value === "days" || event.target.value === "never" ? event.target.value : "");
            }} />
          {expiryMode === "days" && <Input type="number" inputMode="numeric" min={1} max={3652058} step={1} required
            label={t("loyaltyExpiry.days")} value={expiryDays} onChange={event => setExpiryDays(event.target.value)} />}
        </div>}
        <Input required label={t("kpiRules.reason")} maxLength={300} value={terms.evidence}
          onChange={event => setTerms({ ...terms, evidence: event.target.value })} />
      </fieldset>
      {save.error && <ErrorState error={save.error} />}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" disabled={save.isPending} onClick={close}>{t("common.cancel")}</Button>
        <Button type="submit" disabled={!valid} isLoading={save.isPending}>{t("common.save")}</Button>
      </div>
    </form>
  </Modal>;
}

function DraftHistory({ business, user, draft, currency, onClose }: {
  business: Business; user: Id; draft: LoyaltyDraft; currency: string; onClose: () => void;
}) {
  const { t } = useI18n();
  const [cursors, setCursors] = useState<(number | undefined)[]>([undefined]);
  const [selected, setSelected] = useState(draft);
  const [amount, setAmount] = useState("");
  const [day, setDay] = useState(() => dateInTimeZone(new Date(), business.timezone));
  const before = cursors.at(-1);
  const history = useQuery({ queryKey: ["loyalty-program-drafts", business.id, user, draft.id, before],
    queryFn: ({ signal }) => loyaltyProgramsApi.history(business.id, draft.id, before, signal), retry: false, gcTime: 0 });
  const preview = useMutation({ mutationFn: () => loyaltyProgramsApi.preview(business.id, selected, amount.replace(",", "."), day) });
  return <Modal open title={draft.name} onClose={onClose}>
    <div className="space-y-3">
      <h3 className="font-semibold">{t("loyaltyPrograms.history")}</h3>
      {history.isPending && <LoadingState />}
      {history.error && <ErrorState error={history.error} onReadRetry={() => history.refetch()} />}
      {!history.error && history.data && <>
        <ul className="max-h-52 divide-y divide-platforma-border overflow-auto">{history.data.items.map(row => <li className="py-2" key={row.revision}>
          <p className="break-words font-semibold">{t("loyaltyPrograms.version", { revision: row.revision })} · {row.name}</p>
          <DraftSummary draft={row} />
          <p className="break-words text-sm text-platforma-subtle">{row.evidence}</p>
          <Button variant="secondary" disabled={row.revision === selected.revision || preview.isPending}
            onClick={() => { setSelected(row); preview.reset(); }}>{t("loyaltyPrograms.selectVersion")}</Button>
        </li>)}</ul>
        {(cursors.length > 1 || history.data.next) && <div className="flex flex-wrap gap-2">
          <Button variant="secondary" disabled={cursors.length < 2} onClick={() => setCursors(current => current.slice(0, -1))}>{t("pagination.previous")}</Button>
          <Button variant="secondary" disabled={!history.data.next} onClick={() => setCursors(current => [...current, history.data.next ?? undefined])}>{t("pagination.next")}</Button>
        </div>}
        <form className="space-y-3 border-t border-platforma-border pt-3" onSubmit={event => {
          event.preventDefault(); if (!preview.isPending) preview.mutate();
        }}>
          <h3 className="font-semibold">{t("loyaltyPrograms.preview")} · {t("loyaltyPrograms.version", { revision: selected.revision })}</h3>
          <fieldset className="grid gap-3 sm:grid-cols-2" disabled={preview.isPending}>
            <Input required inputMode="decimal" pattern={amountPattern} value={amount}
              label={t("loyaltyPrograms.previewAmount", { currency })} onChange={event => { setAmount(event.target.value); preview.reset(); }} />
            <Input required type="date" label={t("loyaltyPrograms.previewDate")} value={day}
              onChange={event => { setDay(event.target.value); preview.reset(); }} />
          </fieldset>
          <Button type="submit" isLoading={preview.isPending}>{t("loyaltyPrograms.calculate")}</Button>
          {preview.error && <ErrorState error={preview.error} />}
          {preview.data?.state === "outside_period" && <StatusNotice tone="info" title={t("loyaltyPrograms.outsidePeriod")} />}
          {preview.data?.state === "estimate" && <>
            <StatusNotice tone="info" title={t("loyaltyPrograms.points", { value: preview.data.points ?? "—" })}
              description={t(`loyaltyPrograms.budget.${preview.data.budget}`)} />
            <LoyaltyExpiryPreview expiry={preview.data.expiry} />
          </>}
        </form>
      </>}
    </div>
  </Modal>;
}
