import { useEffect, useRef, useState } from "react";
import { AlertTriangle, FileText } from "lucide-react";
import type { TemplateLanguage, TemplateLayout } from "../../../api/medicalTemplates";
import { Button } from "../../../components/ui/Button";
import { LoadingState } from "../../../components/ui/StateViews";
import { prepareLanguage, translate, useI18n } from "../../../lib/i18n";
import { documentFieldLabel } from "./TemplateFields";
import { consentStarters } from "./templateStarters";
import { TemplateGrid as Grid } from "./TemplateGrid";
import { fieldCodes, planField, project, styleClasses, type LayoutIssue } from "./templateLayout";

type Mode = "adult" | "child" | "noName" | "sourceMode";
type Props = { title: string; layout: TemplateLayout; locale: TemplateLanguage; sourceCode?: string };
type SheetProps = Props & { initialMode?: Mode; issue?: LayoutIssue | null; full?: boolean; active?: number };

// Isolated examples only. No visit lookup and no example values in the submitted template.
function sample(locale: TemplateLanguage, child: boolean, sourceCode?: string) {
  const value = (key: string) => translate(locale, `medical.editor.sample.${key}`);
  const consent = consentStarters.find(name => name + "_consent" === sourceCode);
  const profile = consent && consent !== "general" ? consent : null;
  const tooth = ["caries", "surgery", "prosthetics", "endodontics"].includes(profile ?? "") ? child ? "54" : "16" : "—";
  const step = profile ? value(profile + ".step") : value("step2");
  const steps = [
    ["1", profile ? tooth : child ? "54" : "16", value("examination")],
    ["2", profile ? tooth : child ? "54" : "16", step],
    ["3", "—", value("step3")],
  ];
  const values: Record<string, string> = {
    "patient.full_name": value(child ? "child" : "patient"), "patient.iin": "000000000000",
    "patient.age": child ? "7" : "34", "patient.phone": "+7 000 000 00 01",
    "appointment.service": value("booking"), "appointment.scheduled_at": "13.12.2026 10:00",
    "encounter.started_local": "13.12.2026 10:05",
    "patient.date_of_birth": child ? "2019-05-08" : "1992-04-18", "patient.sex": value("sex"), "patient.address": value("home"),
    "clinic.name": value("clinic"), "clinic.legal_name": value("legal"), "clinic.tax_id": "000000000000",
    "clinic.address": value("address"), "clinic.phone": "+7 000 000 00 00", "clinic.license": "000000",
    "branch.name": value("branch"), "branch.address": value("address"), "branch.city": value("city"),
    "branch.phone": "+7 000 000 00 00", "doctor.full_name": value("doctor"), "doctor.specialty": value("specialty"),
    "doctor.position": value("position"), "doctor.qualification": value("qualification"),
    "record.number": child ? "МК-000002" : "МК-000001", "encounter.date": "2026-12-13", "encounter.time": "10:00:00",
    [planField]: steps.map(([n, teeth, description]) => n + ". " + (teeth === "—" ? "" : "[FDI: " + teeth + "] ") + description).join("\n"),
  };
  values["clinical.care_plan"] = values[planField];
  values["clinical.procedure_items"] = "1. " + value("procedures");
  if (profile) {
    values["clinical.diagnosis"] = value(profile + ".finding");
    values["clinical.plan"] = step;
    if (!child) {
      const service = translate(locale, "medical.templateStarters." + profile);
      values["appointment.service"] = service.charAt(0).toUpperCase() + service.slice(1);
    }
  }
  const lookup = (code: string) => {
    if (Object.prototype.hasOwnProperty.call(values, code)) return values[code];
    if (code.startsWith("clinical.") && code !== planField) {
      const key = code.endsWith("_not_applicable_reason") ? "reason" : code.slice("clinical.".length);
      return value(key);
    }
    return values[code];
  };
  return { steps, lookup };
}

export function TemplatePage({ layout, locale, title, mode, sourceCode }: Props & { mode: Mode }) {
  const { t } = useI18n();
  const { lookup, steps } = sample(locale, mode === "child", sourceCode);
  const raw = mode === "sourceMode";
  const local = (key: string) => translate(locale, key);
  function fill(text: string) {
    return text.split(/(\{\{[^{}]{1,128}\}\})/g).map((fragment, index) => {
      if (index % 2 === 0) return fragment;
      const field = fragment.slice(2, -2).trim();
      const name = documentFieldLabel(field, local);
      const replacement = name ? lookup(field) : undefined;
      return raw ? <span key={index} title={name ?? field} className="rounded bg-surface-muted px-1 text-brand-700">{fragment}</span> :
        <span key={index} title={name ?? field} className="text-brand-700">{replacement ?? fragment}</span>;
    });
  }
  return <article lang={locale} data-testid="template-sheet" className="mx-auto min-h-80 max-w-[46rem] space-y-4 border border-platforma-border bg-surface-card p-4 text-sm leading-6 text-platforma-text shadow-xs [overflow-wrap:anywhere] sm:p-7">
    <div className="flex items-start justify-between gap-2 border-b border-platforma-border pb-3 text-xs text-platforma-subtle">
      <span className="font-semibold">PlatformaCRM</span><span className="text-right">{local(raw ? "medical.editor.sourceLabel" : "medical.editor.sampleLabel")}</span>
    </div>
    <h3 className="text-center text-lg font-bold leading-6">{title.trim() || t("medical.editor.untitled")}</h3>
    {!project(layout).trim() ? <p className="text-center text-platforma-subtle">{t("medical.editor.previewEmpty")}</p> :
      layout.blocks.map((block, index) => {
        if (block.kind === "table") return <Grid key={index} index={index} headers={block.headers.map(fill)} rows={block.rows.map(row => row.map(fill))} />;
        if (block.kind === "plan") return <Grid key={index} index={index} plan
          headers={["step", "teeth", "description"].map(name => local(`medical.editor.${name}`))}
          rows={raw ? [["№", "FDI", "{{clinical.plan_steps}}"]] : steps} />;
        return <div key={index} data-template-block={index} className={"whitespace-pre-wrap " + styleClasses(block.style)}>
          {block.kind === "section" && <h4 className="font-semibold">{fill(block.title)}</h4>}
          <p>{fill(block.text)}</p>
        </div>;
      })}
  </article>;
}

export function TemplateSheet({ title, layout, locale, sourceCode, initialMode = "adult", issue, active, full }: SheetProps) {
  const { t, language } = useI18n();
  const [mode, setMode] = useState<Mode>(initialMode);
  const [ready, setReady] = useState<TemplateLanguage | null>(language);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const viewport = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ready === locale) return;
    let current = true;
    setFailed(false);
    void prepareLanguage(locale).then(() => { if (current) setReady(locale); })
      .catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [locale, ready, attempt]);
  const missing = mode === "noName" && fieldCodes(project(layout)).includes("patient.full_name");
  const visible = !issue && !missing && ready === locale;
  useEffect(() => {
    const container = viewport.current;
    if (!container || full || active == null || !visible) return;
    const block = container.querySelector(`[data-template-block="${active}"]`);
    if (active === 0) container.scrollTop = 0;
    else if (block) {
      const rect = block.getBoundingClientRect();
      const bounds = container.getBoundingClientRect();
      if (rect.top < bounds.top || rect.bottom > bounds.bottom) container.scrollTop += rect.top - bounds.top - 16;
    }
  }, [active, full, visible, layout.blocks.length]);
  return <section aria-label={t("medical.editor.preview")} className="min-w-0 space-y-3" data-testid="template-preview">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="flex items-center gap-2 text-sm font-semibold"><FileText size={17} aria-hidden />{t("medical.editor.preview")}</h3>
    </div>
    <div className="flex flex-wrap gap-1" role="group" aria-label={t("medical.editor.previewMode")}>
      {(["adult", "child", "noName", "sourceMode"] as const).map(option => <Button key={option} type="button" size="sm"
        variant="ghost" className={mode === option ? "bg-surface-muted px-2 text-brand-700 ring-1 ring-inset ring-brand-500" : "px-2"}
        aria-pressed={mode === option} onClick={() => setMode(option)}>{t(`medical.editor.${option}`)}</Button>)}
    </div>
    <div ref={viewport} tabIndex={full ? undefined : 0} role="region" aria-label={t("medical.editor.sampleLabel")}
      className={"platforma-focus-ring overflow-y-auto rounded-control bg-surface-muted p-2 sm:p-4 " + (full ? "" : "max-h-[clamp(20rem,46dvh,42rem)]")}>
      {issue || missing ? <div role="status" className="flex min-h-40 items-start gap-3 p-3 text-sm [overflow-wrap:anywhere]">
        <AlertTriangle size={18} aria-hidden className="shrink-0" />
        {issue ? t(issue.key, { field: issue.field ?? "" }) : t("medical.editor.missingName")}
      </div> : ready !== locale ? failed ? <Button type="button" variant="secondary"
        onClick={() => setAttempt(value => value + 1)}>{t("common.retry")}</Button> : <LoadingState /> :
        <TemplatePage layout={layout} title={title} locale={locale} mode={mode} sourceCode={sourceCode} />}
    </div>
  </section>;
}
