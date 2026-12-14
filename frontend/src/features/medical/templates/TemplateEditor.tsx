import { useMemo, useRef, useState } from "react";
import { ArrowLeft, Columns2, Eye, ListChecks } from "lucide-react";
import { medicalTemplatesApi, type TemplateVersion, type TemplateMetadata, type TemplateSeed } from "../../../api/medicalTemplates";
import { useCrmConfirm } from "../../../components/actions/useCrmConfirm";
import { Button } from "../../../components/ui/Button";
import { Input } from "../../../components/ui/Input";
import { Textarea } from "../../../components/ui/Textarea";
import { useI18n } from "../../../lib/i18n";
import { cn } from "../../../lib/cn";
import { MedicalRoleCommand, type RoleFormControl } from "../roles/MedicalRoleCommand";
import { TemplateClassification } from "./TemplateClassification";
import { documentFieldLabel, useTemplateFields } from "./TemplateFields";
import { TemplateSheet } from "./TemplateSheet";
import { TemplateBlockEditor, TemplateOutline } from "./TemplateStructure";
import { TemplateWordImport } from "./TemplateWordImport";
import { TemplateStarterPicker } from "./TemplateStarterPicker";
import { fieldCodes, inspectLayout, planField, project, sameLayout, textLayout } from "./templateLayout";
import { useTemplateDraft } from "./useTemplateDraft";

export function TemplateEditor({ businessId, version, control, api = medicalTemplatesApi, initial }: {
  initial?: TemplateSeed;
  api?: typeof medicalTemplatesApi; businessId: number; version: TemplateVersion | null; control: RoleFormControl;
}) {
  const confirmCrm = useCrmConfirm();
  const { t, language } = useI18n();
  const originalTitle = version?.template.title ?? initial?.title ?? "";
  const original = useMemo(() => version?.layout ?? initial?.layout ??
    textLayout(version?.template.text ?? initial?.text ?? ""), [version, initial]);
  const [title, setTitle] = useState(originalTitle);
  const [reason, setReason] = useState("");
  const [view, setView] = useState<"edit" | "preview" | "compare">("edit");
  const initialMetadata: TemplateMetadata = version?.metadata ?? { language: "", category: "", specialty: "", services: [] };
  const [metadata, setMetadata] = useState(initial?.metadata ?? initialMetadata);
  const [chosenSource, setChosenSource] = useState<TemplateSeed["library_source"]>();
  const [importedFields, setImportedFields] = useState<Record<string, string>>();
  const draft = useTemplateDraft(original);
  const catalog = useTemplateFields(businessId, control.onDenied);
  const workspace = useRef<HTMLDivElement>(null);
  const { layout } = draft;
  const text = useMemo(() => project(layout), [layout]);
  const codes = useMemo(() => fieldCodes(text), [text]);
  const issue = useMemo(() => inspectLayout(layout, catalog.fields), [layout, catalog.fields]);
  const pendingFields = !catalog.fields && !!codes.length;
  const metadataChanged = JSON.stringify(metadata) !== JSON.stringify(initialMetadata);
  const contentChanged = title !== originalTitle || !sameLayout(layout, original);
  const dirty = (!version && !!initial) || contentChanged || !!reason || metadataChanged;
  const locale = metadata.language || language;
  const origin = version?.library_source ?? initial?.library_source ?? chosenSource;
  const payload = title.trim() && dirty && text.trim() && !issue && !pendingFields ? { business_id: businessId, title, text, layout, reason,
    ...(!version && origin ? { library_source: origin } : {}),
    ...(metadataChanged ? { metadata: { language: metadata.language, category: metadata.category,
      specialty: metadata.specialty, service_ids: metadata.services.map(service => service.id) } } : {}) } : null;

  const comment = <Textarea aria-label={t("medical.templates.reason")} placeholder={t("medical.templates.reason")}
    value={reason} rows={1} className="min-h-10! py-1.5!" maxLength={2000} onChange={event => setReason(event.target.value)} />;

  function changeView(next: typeof view) {
    setView(next);
    requestAnimationFrame(() => {
      workspace.current?.focus({ preventScroll: true });
      workspace.current?.scrollIntoView({ block: "start" });
    });
  }

  return <div data-template-editor className="[&>form>div:last-child]:sticky [&>form>div:last-child]:-bottom-4 sm:[&>form>div:last-child]:-bottom-5 [&>form>div:last-child]:z-10 [&>form>div:last-child]:justify-end [&>form>div:last-child]:border-t [&>form>div:last-child]:border-platforma-border [&>form>div:last-child]:bg-surface-card [&>form>div:last-child]:py-2">
    <MedicalRoleCommand payload={payload} dirty={dirty} control={control} label={t("common.save")}
      submit={(data, key) => version ? api.update(version.template_id, { ...data, expected_revision: version.revision }, key) : api.create(data, key)}>
      {view === "edit" && <>
        {!version && !initial && <div className="flex flex-wrap items-start gap-2">
          <div className="min-w-0 has-[[open]]:basis-full">
            <TemplateStarterPicker businessId={businessId} onDenied={control.onDenied}
              disabled={control.guard.current.pending} onChoose={async starter => {
              if (control.guard.current.pending || ((title.trim() || text.trim()) && !(await confirmCrm(t("medical.templateStarters.replace"))))) return false;
              setTitle(starter.title);
              draft.load(starter.layout ?? textLayout(starter.text));
              setImportedFields(undefined);
              setChosenSource(starter.library_source);
              setMetadata(current => ({ ...current, language: starter.metadata?.language ?? language, category: starter.metadata?.category ?? "" }));
              return true;
            }} />
          </div>
          <TemplateWordImport businessId={businessId} onApply={async (name, importedText, labels) => {
            if (text.trim() && !(await confirmCrm(t("medical.wordImport.replace")))) return false;
            setTitle(current => current || name.slice(0, 255));
            draft.load(textLayout(importedText));
            setChosenSource(undefined);
            setImportedFields(labels);
            return true;
          }} />
        </div>}
        <TemplateClassification businessId={businessId} value={metadata} fixedLanguage={!!origin}
          nameControl={<Input label={t("medical.templates.title")} value={title} required maxLength={255} onChange={event => setTitle(event.target.value)} />}
          onChange={setMetadata} onDenied={control.onDenied} />
      </>}
      {importedFields ? <div className="space-y-2">
        <p className="whitespace-pre-wrap break-words rounded-control border border-platforma-border p-4 text-sm">
          {text.replace(/\{\{([\w.]+)\}\}/g, (token, field: string) => importedFields[field] ? `[${importedFields[field]}]` : token)}
        </p>
        <Button type="button" variant="secondary" onClick={() => setImportedFields(undefined)}>{t("medical.wordImport.editText")}</Button>
        {comment}
      </div> : <div ref={workspace} tabIndex={-1} className="min-w-0 space-y-3 outline-none">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-y border-platforma-border py-2">
          <div className="min-w-0 basis-56 flex-1">{comment}</div>
          {view === "edit" ? <>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              {(version || initial) && <Button type="button" variant="ghost" size="sm" onClick={() => changeView("compare")}>
                <Columns2 size={16} aria-hidden />{t("medical.editor.changes")}</Button>}
              <Button type="button" variant="secondary" size="sm" onClick={() => changeView("preview")}>
                <Eye size={16} aria-hidden />{t("medical.templateStarters.preview")}</Button>
            </div>
          </> : <Button type="button" variant="secondary" size="sm" onClick={() => changeView("edit")}>
            <ArrowLeft size={16} aria-hidden />{t("medical.editor.back")}</Button>}
        </div>
        {issue && <div className="flex flex-wrap items-center gap-2 text-sm text-platforma-danger" role="alert">
          <p className="min-w-0 break-words">{t(issue.key, { field: issue.field ?? "" })}</p>
          <Button type="button" variant="secondary" size="sm" onClick={() => { setView("edit"); draft.select(issue.block, issue.position); }}>
            {t("medical.editor.missingBlock", { index: issue.block + 1 })}</Button>
        </div>}
        <div className={cn("grid min-w-0 gap-4",
          view === "edit" && "lg:grid-cols-[12rem_minmax(0,1fr)] xl:grid-cols-[12rem_minmax(0,1fr)_minmax(0,1.08fr)]",
          view === "compare" && "lg:grid-cols-2")}>
          {view === "edit" && <>
            <TemplateOutline draft={draft} hasPlan={!!catalog.fields?.includes(planField)} />
            <div className="min-w-0 space-y-3 border-t border-platforma-border pt-2 lg:border-l lg:border-t-0 lg:pl-4 lg:pt-0">
              <TemplateBlockEditor draft={draft} catalog={catalog} />
              {codes.length > 0 && !issue && !pendingFields && <details className="text-sm">
                <summary className="platforma-focus-ring cursor-pointer py-2 font-semibold">
                  <ListChecks className="mx-1 inline" size={16} aria-hidden />{t("medical.editor.used", { count: codes.length })}
                </summary>
                <dl className="divide-y divide-platforma-border">
                  {codes.map(code => <div className="flex flex-wrap justify-between gap-1 py-1" key={code}>
                    <dt>{documentFieldLabel(code, t)}</dt><dd className="break-all text-platforma-subtle">{"{{" + code + "}}"}</dd>
                  </div>)}
                </dl>
              </details>}
            </div>
          </>}
          {view === "compare" && <div className="min-w-0 space-y-3">
            <h3 className="font-semibold">{t("medical.editor.original")}</h3>
            <TemplateSheet full layout={original} locale={version?.metadata?.language || initial?.metadata?.language || language}
              title={originalTitle} initialMode="sourceMode" sourceCode={origin?.code} />
          </div>}
          <div className={cn("min-w-0 space-y-3", view === "edit" && "hidden border-l border-platforma-border pl-4 xl:block")}>
            {view === "compare" && <h3 className="font-semibold">{t("medical.editor.current")}</h3>}
            <TemplateSheet key={view === "compare" ? "new" : "current"} full={view !== "edit"} title={title} layout={layout}
              active={draft.active} sourceCode={origin?.code}
              initialMode={view === "compare" ? "sourceMode" : origin?.code === "history_child" ? "child" : "adult"} locale={locale}
              issue={issue ?? (pendingFields ? { key: "medical.editor.waiting", block: 0 } : null)} />
          </div>
        </div>
        {initial && view === "edit" && <p className="text-sm text-platforma-subtle">{t(origin ? "medical.catalog.reviewHint" : "medical.catalog.copyHint")}</p>}
        {view !== "edit" && <p className="text-sm text-platforma-subtle">{t("medical.editor.draftNote")}</p>}
      </div>}
    </MedicalRoleCommand>
  </div>;
}
