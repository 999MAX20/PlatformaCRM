import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { taxApplicability, taxKinds, taxRulesApi, type TaxKind, type TaxRuleDraft, type TaxTerms } from "../../api/taxRules";
import { usePageHeader } from "../../components/layout/PageHeaderContext";
import { Button } from "../../components/ui/Button";
import { Surface } from "../../components/ui/Card";
import { isCalendarDate } from "../../components/ui/DateRangePicker";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { Textarea } from "../../components/ui/Textarea";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { dateInTimeZone, formatDate, formatDateTime } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Business, Id } from "../../types";
import { exactFinanceAmounts } from "../analytics/financeAmounts";
import { useAuth } from "../auth/AuthProvider";
import { FormShell } from "../management/FormShell";

const linkStyle = "platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4";

export default function TaxRulesPage() {
  const { t } = useI18n();
  const { user } = useAuth();
  const { business, error, isLoading } = useActiveBusiness();
  const { setPageHeader } = usePageHeader();
  useEffect(() => {
    setPageHeader({ title: t("taxRules.title") });
    return () => setPageHeader(null);
  }, [setPageHeader, t]);
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  return <TaxRulesWorkspace business={business} user={user.id} key={`${business.id}:${user.id}`} />;
}

function TaxRulesWorkspace({ business, user }: { business: Business; user: Id }) {
  const { t } = useI18n();
  const [kind, setKind] = useState<TaxKind>();
  const [cursors, setCursors] = useState<(number | undefined)[]>([undefined]);
  const [editing, setEditing] = useState<TaxRuleDraft | "new">();
  const [history, setHistory] = useState<TaxRuleDraft>();
  const [example, setExample] = useState<TaxRuleDraft>();
  const query = useQuery({ queryKey: ["tax-rule-drafts", business.id, user, kind, cursors.at(-1)],
    queryFn: ({ signal }) => taxRulesApi.list(business.id, kind, cursors.at(-1), signal), retry: false, gcTime: 0 });
  const data = query.isSuccess ? query.data : undefined;
  return <section className="min-w-0 space-y-4">
    <h1 className="text-xl font-semibold lg:sr-only">{t("taxRules.title")}</h1>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Link to="/app/settings#finance-capabilities" className={linkStyle}>{t("settings.section.finance-capabilities")}</Link>
      {data?.state === "ready" && <Button onClick={() => setEditing("new")}>{t("taxRules.add")}</Button>}
    </div>
    {query.isPending && <LoadingState />}
    {query.error && <ErrorState error={query.error} onReadRetry={() => query.refetch()} />}
    {data && <>
      <p className="break-words text-sm text-platforma-subtle">{data.organization} · {data.currency}</p>
      {data.state === "setup_required" ? <StatusNotice tone="info" title={t("taxRules.setup")} /> : <>
        <p className="text-sm text-platforma-subtle">{t("taxRules.scope")}</p>
        <div className="max-w-sm"><Select label={t("taxRules.kind")} value={kind ?? ""}
          options={[{ value: "", label: t("common.all") }, ...taxKinds.map(value => ({ value, label: t(`taxRules.kind.${value}`) }))]}
          onChange={event => { setKind(taxKinds.find(value => value === event.target.value)); setCursors([undefined]); }} /></div>
        {data.items.length === 0 ? <EmptyState title={t("taxRules.empty")} /> : <ul className="space-y-2">
          {data.items.map(draft => <li key={draft.rule}><Surface padding="md" className="space-y-2">
            <h2 className="break-words font-semibold">{draft.name}</h2>
            <TermsSummary draft={draft} timeZone={business.timezone} />
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => setEditing(draft)}>{t("taxRules.revise")}</Button>
              <Button variant="ghost" onClick={() => setHistory(draft)}>{t("bankTariff.history")}</Button>
              {draft.tax_kind === "vat" && <Button variant="ghost" onClick={() => setExample(draft)}>{t("taxRules.vatExample")}</Button>}
            </div>
          </Surface></li>)}
        </ul>}
        <PageButtons cursors={cursors} update={setCursors} next={data.next} />
      </>}
    </>}
    {editing && <TaxRuleEditor business={business} current={editing === "new" ? undefined : editing} close={() => setEditing(undefined)}
      saved={() => { setEditing(undefined); setCursors([undefined]); }} />}
    {history && !example && <TaxRuleHistory business={business} user={user} draft={history} close={() => setHistory(undefined)}
      onExample={setExample} key={history.rule} />}
    {example && <VATRuleExample business={business} draft={example} close={() => setExample(undefined)}
      key={`${example.rule}:${example.revision}`} />}
  </section>;
}

function TermsSummary({ draft, timeZone }: { draft: TaxRuleDraft; timeZone: string }) {
  const { t, language } = useI18n();
  const { money, decimal } = exactFinanceAmounts(language);
  const end = draft.ends_on ? formatDate(draft.ends_on, "UTC", language) : t("kpiRules.noEnd");
  return <div className="space-y-1 break-words text-sm text-platforma-subtle">
    <p>{t("taxRules.version", { number: draft.revision })} · {t(`taxRules.kind.${draft.tax_kind}`)} · {t(`taxRules.${draft.applicability}`)}</p>
    <p>{formatDate(draft.starts_on, "UTC", language)} – {end}</p>
    <p>{draft.basis}{draft.rate !== null && ` · ${decimal(draft.rate)} %`}{draft.fixed_amount !== null && ` · ${money(draft.fixed_amount)}`}</p>
    {draft.vat_price && <p>{t(`taxExample.${draft.vat_price}`)}</p>}
    <p>{draft.evidence}</p>
    <p>{formatDateTime(draft.created_at, timeZone, true, language)}{draft.author !== null && ` · ${t("taxRules.author", { id: draft.author })}`}</p>
  </div>;
}

function PageButtons({ cursors, next, update }: {
  cursors: (number | undefined)[]; next: number | null; update: (value: (number | undefined)[]) => void;
}) {
  const { t } = useI18n();
  if (!next && cursors.length < 2) return null;
  return <div className="flex flex-wrap gap-2">
    <Button variant="secondary" disabled={cursors.length < 2} onClick={() => update(cursors.slice(0, -1))}>{t("pagination.previous")}</Button>
    <Button variant="secondary" disabled={next === null} onClick={() => { if (next !== null) update([...cursors, next]); }}>
      {t("pagination.next")}
    </Button>
  </div>;
}

function TaxRuleHistory({ business, user, draft, close, onExample }: {
  business: Business; user: Id; draft: TaxRuleDraft; close: () => void; onExample: (draft: TaxRuleDraft) => void;
}) {
  const { t } = useI18n();
  const [cursors, setCursors] = useState<(number | undefined)[]>([undefined]);
  const query = useQuery({ queryKey: ["tax-rule-drafts", business.id, user, "history", draft.rule, cursors.at(-1)],
    queryFn: ({ signal }) => taxRulesApi.history(business.id, draft.rule, cursors.at(-1), signal), retry: false, gcTime: 0 });
  return <Modal open title={t("bankTariff.history")} onClose={close}>
    <h3 className="mb-3 break-words font-semibold">{draft.name}</h3>
    {query.isPending ? <LoadingState /> : query.error ? <ErrorState error={query.error} /> : <>
      <ul className="divide-y divide-platforma-border">{query.data.items.map(item => <li className="py-3" key={item.revision}>
        <TermsSummary draft={item} timeZone={business.timezone} />
        {item.tax_kind === "vat" && <Button variant="ghost" onClick={() => onExample(item)}>{t("taxRules.vatExample")}</Button>}
      </li>)}</ul>
      <PageButtons cursors={cursors} update={setCursors} next={query.data.next} />
    </>}
  </Modal>;
}

const vatResultKeys = ["revenue_without_vat", "output_vat", "price_with_vat"] as const;

function VATRuleExample({ business, draft, close }: { business: Business; draft: TaxRuleDraft; close: () => void }) {
  const { t, language } = useI18n();
  const { money } = exactFinanceAmounts(language);
  const [price, setPrice] = useState("");
  const example = useMutation({ mutationFn: (amount: string) => taxRulesApi.vatExample(business.id, draft.rule, draft.revision, amount) });
  return <Modal open size="lg" title={t("taxRules.vatExample")} onClose={close}>
    <div className="space-y-4">
      <div className="space-y-1">
        <h3 className="break-words font-semibold">{draft.name}</h3>
        <TermsSummary draft={example.data?.draft ?? draft} timeZone={business.timezone} />
      </div>
      <p className="text-sm text-platforma-subtle">{t("taxRules.vatExampleHint")}</p>
      <form className="space-y-3" onSubmit={event => {
        event.preventDefault();
        if (!example.isPending) example.mutate(price.replace(",", "."));
      }}>
        <Input label={t("taxExample.price")} value={price} inputMode="decimal" required maxLength={15}
          disabled={example.isPending} pattern="[0-9]{1,12}([.,][0-9]{1,2})?"
          onChange={event => { setPrice(event.target.value); example.reset(); }} />
        <Button type="submit" disabled={!price} isLoading={example.isPending}>{t("payablesPreview.calculate")}</Button>
      </form>
      {example.error && <ErrorState inFlow error={example.error} />}
      {example.data?.state === "insufficient_rule" && <StatusNotice tone="warning" title={t("taxRules.vatExampleIncomplete")} />}
      {example.data?.state === "example" && <dl className="space-y-2">
        {vatResultKeys.map(key => <div className="flex items-baseline justify-between gap-2" key={key}>
          <dt className="text-sm text-platforma-subtle">{t(`taxExample.${key}`)}</dt>
          <dd className="shrink-0 font-semibold">{money(example.data?.[key] ?? null)}</dd>
        </div>)}
      </dl>}
    </div>
  </Modal>;
}

function TaxRuleEditor({ business, current, close, saved }: { business: Business; current?: TaxRuleDraft; close: () => void; saved: () => void }) {
  const { t } = useI18n();
  const [name, setName] = useState(current?.name ?? "");
  const [kind, setKind] = useState<TaxKind | "">(current?.tax_kind ?? "");
  const [terms, setTerms] = useState<Omit<TaxTerms, "applicability"> & { applicability: TaxTerms["applicability"] | "" }>(() => ({
    applicability: current?.applicability ?? "", basis: current?.basis ?? "", rate: current?.rate ?? null,
    fixed_amount: current?.fixed_amount ?? null, vat_price: current?.vat_price ?? "", evidence: "",
    starts_on: current?.starts_on ?? dateInTimeZone(new Date(), business.timezone), ends_on: current?.ends_on ?? null,
  }));
  const [measure, setMeasure] = useState<"rate" | "fixed_amount">(current?.fixed_amount ? "fixed_amount" : "rate");
  const attempt = useRef<{ payload: string; key: string } | null>(null);
  const committed = useRef(false);
  const taxable = terms.applicability === "taxable";
  const vatTreatment = kind === "vat" && (taxable || terms.applicability === "zero_rate");
  function change<K extends keyof typeof terms>(key: K, value: (typeof terms)[K]) {
    setTerms(previous => ({ ...previous, [key]: value }));
  }
  const valid = Boolean(kind && terms.applicability && name.trim() && terms.basis.trim() && terms.evidence.trim()) &&
    isCalendarDate(terms.starts_on) && (!terms.ends_on || terms.starts_on <= terms.ends_on) && (!taxable || Boolean(terms[measure]));
  return <FormShell title={t(current ? "taxRules.revise" : "taxRules.add")} canSubmit={valid} queryKeys={["tax-rule-drafts"]}
    onClose={() => { if (committed.current) saved(); else close(); }} save={async () => {
      if (!kind || !terms.applicability) throw new Error(t("actions.errorValidation"));
      const command = current ? { rule: current.rule, expected_revision: current.revision } : { name: name.trim(), tax_kind: kind };
      const contents = { ...terms, applicability: terms.applicability, rate: taxable && measure === "rate" ? terms.rate : null,
        fixed_amount: taxable && measure === "fixed_amount" ? terms.fixed_amount : null, vat_price: vatTreatment ? terms.vat_price : "" as const };
      const payload = JSON.stringify([command, contents]);
      if (attempt.current?.payload !== payload) attempt.current = { payload, key: crypto.randomUUID() };
      await taxRulesApi.save(business.id, contents, command, attempt.current.key);
      committed.current = true;
    }}>
    {!current && <div className="grid gap-3 sm:grid-cols-2">
      <Input label={t("management.name")} value={name} required maxLength={120} onChange={event => setName(event.target.value)} />
      <Select label={t("taxRules.kind")} value={kind} options={[{ value: "", label: t("taxRules.choose") },
        ...taxKinds.map(value => ({ value, label: t(`taxRules.kind.${value}`) }))]}
        onChange={event => setKind(taxKinds.find(value => value === event.target.value) ?? "")} />
    </div>}
    <Select label={t("taxRules.applicability")} value={terms.applicability} options={[{ value: "", label: t("taxRules.choose") },
      ...taxApplicability.map(value => ({ value, label: t(`taxRules.${value}`) }))]}
      onChange={event => change("applicability", taxApplicability.find(value => value === event.target.value) ?? "")} />
    <Input label={t("taxRules.basis")} value={terms.basis} required maxLength={200} onChange={event => change("basis", event.target.value)} />
    {taxable && <div className="grid gap-3 sm:grid-cols-2">
      <Select label={t("taxRules.calculation")} value={measure} options={[
        { value: "rate", label: t("taxRules.rate") }, { value: "fixed_amount", label: t("taxRules.fixed_amount") },
      ]} onChange={event => setMeasure(event.target.value === "fixed_amount" ? "fixed_amount" : "rate")} />
      <Input label={t(`taxRules.${measure}`)} inputMode="decimal" value={terms[measure] ?? ""} required
        pattern={measure === "rate" ? "[0-9]{1,3}([.,][0-9]{1,4})?" : "[0-9]{1,12}([.,][0-9]{1,2})?"}
        onChange={event => change(measure, event.target.value.replace(",", ".") || null)} />
    </div>}
    {vatTreatment && <Select label={t("taxExample.priceMode")} value={terms.vat_price} options={[
      { value: "", label: t("taxRules.unknown") }, { value: "included", label: t("taxExample.included") },
      { value: "excluded", label: t("taxExample.excluded") },
    ]} onChange={event => change("vat_price", event.target.value as TaxTerms["vat_price"])} />}
    <div className="grid gap-3 sm:grid-cols-2">
      <Input label={t("kpiRules.starts")} type="date" required value={terms.starts_on}
        onChange={event => change("starts_on", event.target.value)} />
      <Input label={t("kpiRules.ends")} type="date" min={terms.starts_on} value={terms.ends_on ?? ""}
        onChange={event => change("ends_on", event.target.value || null)} />
    </div>
    <Textarea label={t("taxRules.evidence")} value={terms.evidence} required maxLength={300}
      onChange={event => change("evidence", event.target.value)} />
  </FormShell>;
}
