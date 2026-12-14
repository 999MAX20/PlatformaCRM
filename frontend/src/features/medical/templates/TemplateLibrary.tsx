import { useEffect, useId, useState } from "react";
import { FileText, LockKeyhole } from "lucide-react";
import { commonTemplatesApi, medicalTemplatesApi as api, type LibraryEntry, type TemplateLanguage, type TemplateLayout,
  type TemplateLibraryData, type TemplateSeed } from "../../../api/medicalTemplates";
import { useCrmConfirm } from "../../../components/actions/useCrmConfirm";
import { Button } from "../../../components/ui/Button";
import { Input } from "../../../components/ui/Input";
import { Modal } from "../../../components/ui/Modal";
import { Select } from "../../../components/ui/Select";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { prepareLanguage, translate, useI18n } from "../../../lib/i18n";
import type { RoleFormControl } from "../roles/MedicalRoleCommand";
import { medicalRoleDenied } from "../roles/useMedicalRolePage";
import { TemplateEditor } from "./TemplateEditor";
import { TemplateSheet } from "./TemplateSheet";
import { consentSeed } from "./templateStarters";
import { documentFieldLabel } from "./TemplateFields";
import { planField, project } from "./templateLayout";

type Destination = "personal" | "common";
const references: Record<string, string> = { dental_form_058: "058", invasive_consent: "invasive" };

const stages: Record<string, string> = {
  caries_consent: "consent", dental_form_058: "record", invasive_consent: "invasive",
  care_refusal: "refusal", history_adult: "history", history_child: "child", paid_care: "paid",
  care_plan: "plan", aftercare: "after", visit_extract: "request", service_act: "act",
};
const first = Object.keys(stages);
const rank = (code: string) => first.includes(code) ? first.indexOf(code) : first.length;
const stage = (entry: LibraryEntry) => stages[entry.code] ?? "consent";

function createSeed(entry: LibraryEntry, language: TemplateLanguage): TemplateSeed | null {
  if (entry.group === "system") return null;
  const label = (key: string) => translate(language, key);
  if (entry.code.endsWith("_consent")) return consentSeed(entry, language, label);
  const title = label(`medical.catalog.name.${entry.code}`);
  const category = label(`medical.catalog.group.${entry.group}`);
  const headings = entry.sections.map(section => label(`medical.catalog.section.${section}`));
  const names = entry.fields.map(field => documentFieldLabel(field, label));
  if ([title, category, ...headings, ...names].some(value => !value || value.startsWith("medical."))) return null;
  const fields = entry.fields.flatMap((field, index) => field === planField ? [] : [`${names[index]}  {{${field}}}`]);
  const layout: TemplateLayout = { schema: 1, blocks: [
    { kind: "text", text: fields.join("\n") },
    ...(entry.fields.includes(planField) ? [{ kind: "plan" as const }] : []),
    ...headings.map(heading => ({ kind: "section" as const, title: heading, text: "____________________________" })),
  ] };
  return { title, text: project(layout), layout,
    metadata: { category, language, specialty: "", services: [] }, library_source: { code: entry.code, revision: entry.revision, language } };
}

function Reference({ code, language }: { code: string; language: TemplateLanguage }) {
  const { t } = useI18n();
  const order = code === "invasive_consent" ? "V1500011386" : "V2000021579";
  return <>
    <p className="text-sm">{t(`medical.catalog.reference.${code}`)}</p>
    {code === "dental_form_058" && <div className="space-y-3 text-sm">
      <div>
        <h3 className="font-semibold">{t("medical.catalog.recordSources")}</h3>
        <ul className="mt-1 list-disc space-y-1 pl-5">
          {["recordPatient", "recordExam", "recordDiary"].map(key => <li key={key}>{t(`medical.catalog.${key}`)}</li>)}
        </ul>
      </div>
      <div>
        <h3 className="font-semibold">{t("medical.catalog.recordPrepare")}</h3>
        <p className="mt-1">{t("medical.catalog.recordRoute")}</p>
      </div>
    </div>}
    <div className="flex flex-wrap gap-x-5 gap-y-3 text-sm font-semibold text-brand-700">
      <a className="platforma-focus-ring underline underline-offset-4 focus-visible:decoration-2 active:text-platforma-text" target="_blank" rel="noopener noreferrer" href={`https://adilet.zan.kz/${language === "kk" ? "kaz" : "rus"}/docs/${order}`}>{t("medical.catalog.referenceLink")}</a>
    </div>
  </>;
}

export function TemplateLibrary({ businessId, canCreate, canCreateCommon, control, onCreated, reference, onReference }: {
  reference: string | null; onReference: (code: string | null) => void;
  businessId: number; canCreate: boolean; canCreateCommon: boolean; control: RoleFormControl; onCreated: (target: Destination) => void;
}) {
  const { t, language } = useI18n();
  const confirmCrm = useCrmConfirm();
  const [data, setData] = useState<TemplateLibraryData | null>(null);
  const [locale, setLocale] = useState<TemplateLanguage>(language);
  const [ready, setReady] = useState<TemplateLanguage | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState("");
  const [phase, setPhase] = useState("");
  const [aliases, setAliases] = useState(false);
  const [editable, setSelected] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const filtersId = useId();
  const selected = ready === locale && data?.language === locale ? data.results.find(entry =>
    (entry.group === "system" ? references[entry.code] : entry.code) === (editable ?? reference)) : undefined;
  const [target, setTarget] = useState<Destination | null>(null);
  const [created, setCreated] = useState<Destination | null>(null);
  const { onDenied } = control;
  const searching = !!query.trim();
  useEffect(() => {
    if (!searching || aliases) return;
    let active = true;
    void Promise.all([prepareLanguage("ru"), prepareLanguage("kk")]).then(() => {
      if (active) setAliases(true);
    }).catch(() => { /* The selected language and entry codes remain searchable offline. */ });
    return () => { active = false; };
  }, [searching, aliases]);
  // Commit the closed editor and clear the settings draft guard before changing the URL.
  useEffect(() => {
    if (created) { setCreated(null); onCreated(created); }
  }, [created, onCreated]);
  useEffect(() => {
    const controller = new AbortController();
    setError(null); setReady(null);
    void Promise.all([api.library(businessId, locale, controller.signal), prepareLanguage(locale)]).then(([response]) => {
      if (controller.signal.aborted) return;
      if (response.language !== locale) throw new Error("Library language mismatch");
      // Only show system cards with a supported reference, including during a rolling update.
      setData({ ...response, results: response.results.filter(entry =>
        entry.group !== "system" || Object.prototype.hasOwnProperty.call(references, entry.code)) });
      setReady(locale);
    }).catch(cause => {
      if (!controller.signal.aborted) { if (medicalRoleDenied(cause)) onDenied(cause); else setError(cause); }
    });
    return () => controller.abort();
  }, [businessId, locale, attempt, onDenied]);
  async function close() {
    if (control.guard.current.pending || (control.guard.current.dirty && !(await confirmCrm(t("medical.clinical.discard"))))) return;
    control.guard.current = { pending: false, dirty: false }; control.onDraft(control.guard.current);
    setTarget(null); setSelected(null);
    if (reference) onReference(null);
  }
  if (error) return <ErrorState error={error} inFlow action={<Button onClick={() => setAttempt(value => value + 1)}>{t("common.retry")}</Button>} />;
  if (!data) return <LoadingState />;
  const name = (entry: LibraryEntry) => translate(locale, `medical.catalog.name.${entry.code}`);
  const category = (entry: LibraryEntry) => t(`medical.catalog.group.${entry.group}`);
  const search = query.trim().normalize("NFKC").toLowerCase();
  const matches = data.results.filter(entry => (!group || group === entry.group) && (!phase || phase === stage(entry)) &&
    [entry.code, category(entry), name(entry), t(`medical.catalog.name.${entry.code}`), t(`medical.catalog.stage.${stage(entry)}`),
      ...(aliases ? (["ru", "kk"] as const).map(lang => translate(lang, `medical.catalog.name.${entry.code}`)) : [])]
      .some(value => value.normalize("NFKC").toLowerCase().includes(search)))
    .sort((a, b) => rank(a.code) - rank(b.code));
  const seed = selected ? createSeed(selected, locale) : null;
  return <section className="space-y-4" aria-label={t("medical.catalog.library")}>
    <p className="text-sm text-platforma-subtle">{t(canCreate || canCreateCommon ? "medical.catalog.libraryHelp" : "medical.catalog.readHelp")}</p>
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-[1.35fr_1.1fr_1fr_0.85fr]">
      <div className="min-w-0">
        <Input type="search" label={t("medical.catalog.search")} maxLength={255} value={query} onChange={event => setQuery(event.target.value)} />
      </div>
      <Button variant="secondary" className="sm:hidden" aria-expanded={expanded} aria-controls={filtersId}
        onClick={() => setExpanded(value => !value)}>{t("medical.catalog.filters")} · {t(`language.${locale}`)}</Button>
      <div id={filtersId} className={expanded ? "contents" : "hidden sm:contents"}>
        <Select label={t("medical.templates.category")} value={group} onChange={event => setGroup(event.target.value)}
          options={[{ value: "", label: t("medical.catalog.allGroups") }, ...Array.from(new Set(data.results.map(entry => entry.group)), value => ({ value, label: t(`medical.catalog.group.${value}`) }))]} />
        <Select label={t("medical.catalog.stage")} value={phase} onChange={event => setPhase(event.target.value)}
          options={[{ value: "", label: t("medical.catalog.allStages") }, ...Array.from(new Set(data.results.map(stage)), value => ({ value, label: t(`medical.catalog.stage.${value}`) }))]} />
        <Select label={t("medical.templates.language")} value={locale} onChange={event => setLocale(event.target.value as TemplateLanguage)}
          options={data.languages.map(value => ({ value, label: t(`language.${value}`) }))} />
      </div>
    </div>
    {ready !== locale ? <LoadingState /> : <>
      <div className="flex min-h-10 flex-wrap items-center justify-between gap-2">
        <p role="status" className="text-sm text-platforma-subtle">{t("medical.catalog.count", { count: matches.length, total: data.results.length })}</p>
        {group || query || phase ? <Button variant="ghost" onClick={() => { setQuery(""); setGroup(""); setPhase(""); }}>{t("medical.templates.resetSearch")}</Button> : null}
      </div>
      {!matches.length ? <p className="py-5 text-center text-sm text-platforma-subtle">{t("medical.templates.noMatches")}</p> : null}
      <ul className="divide-y divide-platforma-border border-t border-platforma-border">{matches.map(entry => {
        const protectedForm = entry.group === "system";
        const Icon = protectedForm ? LockKeyhole : FileText;
        return <li key={entry.code} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
          <div className="flex min-w-0 basis-full items-start gap-3 sm:flex-1">
            <Icon aria-hidden="true" size={19} className={`mt-0.5 shrink-0 ${protectedForm ? "text-platforma-subtle" : "text-brand-700"}`} />
            <div className="min-w-0 break-words">
              <p className="font-semibold" lang={locale}>{name(entry)}</p>
              <p className="text-sm text-platforma-subtle">{category(entry)} · {t(`medical.catalog.stage.${stage(entry)}`)} · {protectedForm ? t("medical.catalog.protected") : t("medical.templates.version", { revision: entry.revision })}</p>
            </div>
          </div>
          <Button variant="secondary" data-focus-return-id={`library-${entry.code}`} className="w-full sm:w-auto"
            onClick={() => protectedForm ? onReference(references[entry.code]) : setSelected(entry.code)}>
            {t(protectedForm ? "medical.templates.open" : "medical.catalog.preview")}
          </Button>
        </li>;
      })}</ul>
    </>}
    <Modal open={!!selected} onClose={close} closeOnBackdrop={false} size="lg" focusReturnId={selected ? `library-${selected.code}` : undefined}
      className={target ? "sm:max-h-[96dvh] sm:max-w-[88rem]" : selected?.layout ? "sm:max-h-[94dvh] sm:max-w-[52rem]" : undefined}
      fitVisualViewport={!!target || !!selected?.layout}
      title={!target && selected?.layout ? name(selected) : t(target === "common" ? "medical.templates.commonCreate" : target === "personal" ? "medical.templates.create" : selected?.group === "system" ? "medical.catalog.protected" : "medical.catalog.preview")}>
      {target && seed ? <TemplateEditor api={target === "common" ? commonTemplatesApi : api} initial={seed} version={null} businessId={businessId}
        control={{ ...control, onSaved: () => { setTarget(null); setSelected(null); setCreated(target); },
          onConflictReload: () => { setTarget(null); setSelected(null); setAttempt(value => value + 1); } }} /> : selected ? <div className="space-y-4">
        {!selected.layout && <h2 className="break-words text-lg font-semibold" lang={locale}>{name(selected)}</h2>}
        {selected.group === "system" ? <Reference code={selected.code} language={locale} /> : seed ? <>
          <p className="text-sm text-platforma-subtle">{category(selected)} · {t(`language.${locale}`)} · {t("medical.templates.version", { revision: selected.revision })}</p>
          {selected.layout ? <p className="text-sm text-platforma-subtle">{t("medical.catalog.consentHint")}</p> :
          <div className="whitespace-pre-wrap break-words rounded-control border border-platforma-border p-4 text-sm leading-6" lang={locale}>
            {seed.text.split(/(\{\{[\w.]+\}\})/).map((part, i) => part.startsWith("{{") ? <code key={i} className="rounded bg-surface-muted px-1 text-brand-700">{part}</code> : part)}
          </div>}
          {!selected.layout && (canCreate || canCreateCommon) ? <p className="text-sm text-platforma-subtle">{t("medical.catalog.reviewHint")}</p> : null}
          <div className="flex flex-wrap gap-2">
            {canCreateCommon ? <Button onClick={() => setTarget("common")}>{t("medical.catalog.createCommon")}</Button> : null}
            {canCreate ? <Button variant={canCreateCommon ? "secondary" : "primary"} onClick={() => setTarget("personal")}>{t("medical.catalog.createPersonal")}</Button> : null}
          </div>
          {selected.layout && <TemplateSheet key={selected.code + locale} full title={seed.title} sourceCode={selected.code}
            layout={selected.layout} locale={locale} initialMode="sourceMode" />}
        </> : <p role="alert">{t("medical.catalog.unknown")}</p>}
      </div> : null}
    </Modal>
  </section>;
}
