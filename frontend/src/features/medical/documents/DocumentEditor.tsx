import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { medicalDocumentsApi as api, type DocumentAccess, type DocumentDraft, type DocumentPreview, type DocumentScope, type DocumentVersion } from "../../../api/medicalDocuments";
import { medicalTemplatesApi, type TemplateRow, type TemplateSearch as SearchFilters } from "../../../api/medicalTemplates";
import { getApiErrorMessage } from "../../../api/client";
import { useCrmConfirm } from "../../../components/actions/useCrmConfirm";
import { Button } from "../../../components/ui/Button";
import { Select } from "../../../components/ui/Select";
import { Textarea } from "../../../components/ui/Textarea";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { useI18n } from "../../../lib/i18n";
import { MedicalRoleCommand, type RoleFormControl } from "../roles/MedicalRoleCommand";
import { medicalRoleDenied } from "../roles/useMedicalRolePage";
import { TemplateDocx } from "../templates/TemplateDocx";
import { documentFieldLabel } from "../templates/TemplateFields";
import { consentInputs, fillConsent } from "./consentVisit";
import { DocumentLayout } from "./DocumentLayout";

export function DocumentEditor({ scope, version, control, previewOnly = false, preparedTemplate, initialTemplateVersion }: {
  scope: DocumentScope; version: DocumentVersion | null; control: RoleFormControl;
  previewOnly?: boolean;
  preparedTemplate?: { version_id: number; token: string };
  initialTemplateVersion?: number;
}) {
  const { t } = useI18n();
  const confirmCrm = useCrmConfirm();
  const [access, setAccess] = useState<DocumentAccess | null>(null);
  const [preview, setPreview] = useState<DocumentPreview | null>(null);
  const [rows, setRows] = useState<TemplateRow[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const [choice, setChoice] = useState<number | null>(version?.snapshot.template_source?.version_id
    ?? initialTemplateVersion ?? preparedTemplate?.version_id ?? null);
  const [before, setBefore] = useState<number | undefined>();
  const [filters, setFilters] = useState<SearchFilters>({});
  useEffect(() => {
    const controller = new AbortController(); setLoading(true); setError(null);
    void (async () => {
      const permissions = await api.access(scope, controller.signal);
      if (choice) {
        const source = await api.preview(scope, choice, version?.document_id, controller.signal);
        if (!controller.signal.aborted) { setPreview(source); setAccess(permissions); }
      } else {
        const page = await medicalTemplatesApi.approved(scope.business_id, before, controller.signal, filters);
        if (!controller.signal.aborted) { setRows(previous => before ? [...previous, ...page.results] : page.results); setCursor(page.next_before_id); setAccess(permissions); }
      }
    })().catch(cause => { if (!controller.signal.aborted) { if (medicalRoleDenied(cause)) control.onDenied(cause); else setError(cause); } })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [scope, choice, before, attempt, control.onDenied, version?.document_id, filters]);
  if (loading && (choice || !access)) return <LoadingState />;
  if (error && (choice || !access)) return <div className="space-y-3">
    <ErrorState message={getApiErrorMessage(error)} action={<Button onClick={() => setAttempt(value => value + 1)}>{t("common.retry")}</Button>} />
    {choice && !version && access ? <Button variant="secondary" onClick={() => { setChoice(null); setPreview(null); setBefore(undefined); }}>{t("medical.documents.changeTemplate")}</Button> : null}
  </div>;
  if (!access || !(version ? access.actions.update : access.actions.create)) return <p role="status">{t("medical.clinical.readOnly")}</p>;
  async function changeTemplate() {
    if (control.guard.current.pending || (control.guard.current.dirty && !(await confirmCrm(t("medical.clinical.discard"))))) return;
    setChoice(null); setPreview(null); setBefore(undefined);
  }
  function filter(value: SearchFilters) {
    setLoading(true); setBefore(undefined); setRows([]); setCursor(null); setFilters(value);
  }
  const preparationToken = preparedTemplate && choice === preparedTemplate.version_id ? preparedTemplate.token : undefined;
  if (preview) return <>
    {previewOnly && <Button variant="secondary" disabled={control.guard.current.pending} onClick={changeTemplate}>{t("medical.documents.changeTemplate")}</Button>}
    <DocumentForm key={preview.source_digest} scope={scope} version={version} preview={preview} previewOnly={previewOnly}
      submitDocument={preparationToken && !version ? (payload, key) => api.create({ ...payload, preparation_token: preparationToken }, key) : undefined}
      control={previewOnly ? { ...control, onConflictReload: () => { setPreview(null); setLoading(true); setAttempt(value => value + 1); } } : control} />
  </>;
  return <div className={previewOnly ? "mx-auto max-w-xl space-y-4" : "space-y-4"}>
    {previewOnly ? <p className="text-sm font-medium text-platforma-subtle">{t("medical.documents.chooseTemplate")}</p>
      : <h2 className="text-base font-semibold">{t("medical.documents.chooseTemplate")}</h2>}
    <div className="grid max-w-2xl gap-3 sm:grid-cols-2">
      <Select label={t("medical.templates.language")} value={filters.language ?? ""} disabled={loading}
        options={[{ value: "", label: t("medical.templates.allLanguages") }, ...(["ru", "kk", "en"] as const).map(language => ({ value: language, label: t(`language.${language}`) }))]}
        onChange={event => filter({ ...filters, language: (event.target.value || undefined) as SearchFilters["language"] })} />
      <Select label={t("medical.templates.scope")} value={filters.scope ?? "all"} disabled={loading}
        options={(["all", "personal", "common"] as const).map(scope => ({ value: scope, label: t(scope === "all" ? "medical.templates.allAvailable" : `medical.templates.${scope}`) }))}
        onChange={event => filter({ ...filters, scope: event.target.value as SearchFilters["scope"] })} />
    </div>
    {loading ? <LoadingState /> : null}
    {error ? <ErrorState message={getApiErrorMessage(error)} action={<Button onClick={() => setAttempt(value => value + 1)}>{t("common.retry")}</Button>} /> : null}
    {!loading && !error && !rows.length ? <p className="text-sm text-platforma-subtle">{t(Object.entries(filters).some(([key, value]) => value && (key !== "scope" || value !== "all")) ? "medical.templates.noMatches" : "medical.documents.noTemplates")}</p> : null}
    <ul className="divide-y divide-platforma-border">{rows.map(row => <li key={row.template_id} className="py-2">
      <Button size="lg" variant="secondary" disabled={loading} className={previewOnly
        ? "h-auto max-w-full justify-start whitespace-normal text-left"
        : "h-auto w-full whitespace-normal text-left"} onClick={() => setChoice(row.version_id)}>
        <span className="min-w-0 break-words">{row.title} · {t("medical.templates.version", { revision: row.revision })}</span>
      </Button>
    </li>)}</ul>
    {cursor && !error ? <Button variant="secondary" disabled={loading} onClick={() => setBefore(cursor)}>{t("medical.templates.more")}</Button> : null}
    <Link to="/app/settings#medical-templates" className="entity-text-link platforma-focus-ring inline-flex min-h-11 items-center">
      {t("settings.section.medical-templates")}
    </Link>
  </div>;
}

export function DocumentForm({ scope, version, preview, control, submitDocument, templateExport = true, previewOnly = false }: {
  scope: Pick<DocumentDraft, "business_id" | "patient_id" | "encounter_id" | "participation_id">;
  version: DocumentVersion | null; preview: DocumentPreview; control: RoleFormControl;
  submitDocument?: (payload: DocumentDraft, key: string) => Promise<unknown>;
  templateExport?: boolean; previewOnly?: boolean;
}) {
  const { t } = useI18n();
  const template = preview.template;
  const initial = version?.snapshot.document_text ?? preview.document_text;
  const [edited, setEdited] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const inputs = useMemo(() => version ? [] : consentInputs(preview), [preview, version]);
  const filled = fillConsent(preview, inputs, answers);
  const text = edited ?? (version ? initial : filled.text);
  const structured = filled.layout && text === filled.text;
  const needsReview = inputs.some(input => !answers[input.block]?.trim());
  const [reason, setReason] = useState("");
  const dirty = !version || text !== initial || !!reason;
  const sheet = <div className="rounded-control bg-surface-muted p-2 sm:p-5">
    <article className="mx-auto min-h-[30rem] max-w-[44rem] space-y-5 break-words border border-platforma-border bg-surface-card p-5 text-base leading-relaxed sm:px-10 sm:py-8">
      <h3 className="text-center text-lg font-bold">{template.template.title}</h3>
      {structured && filled.layout
        ? <DocumentLayout layout={filled.layout} />
        : <div className="whitespace-pre-wrap">{text}</div>}
    </article>
  </div>;
  const payload = dirty ? { business_id: scope.business_id, patient_id: scope.patient_id, encounter_id: scope.encounter_id,
    expected_patient_revision: preview.patient_revision, expected_encounter_revision: preview.encounter_revision,
    expected_source_digest: preview.source_digest,
    template_version_id: template.version_id, document_text: text, reason,
    ...(scope.participation_id ? { participation_id: scope.participation_id } : {}) } : null;
  return <MedicalRoleCommand payload={previewOnly && preview.unknown_fields.length ? null : payload}
    dirty={previewOnly ? text !== initial : dirty} control={control} label={t(previewOnly ? "medical.documents.create" : "medical.clinical.save")}
    submit={(data, key) => submitDocument ? submitDocument(data, key) : version ? api.update(version.document_id, { ...data, expected_document_revision: version.revision }, key) : api.create(data, key)}>
    {!previewOnly && <h2 className="break-words text-base font-semibold">{template.template.title}</h2>}
    <p className="text-sm text-platforma-subtle">{t("medical.documents.sourceVersion", { revision: template.revision })}</p>
    {templateExport && !previewOnly ? <TemplateDocx key={template.version_id} businessId={scope.business_id} versionId={template.version_id} onDenied={control.onDenied} /> : null}
    {!version && preview.missing_fields.length ? <p role="status" className="text-sm text-platforma-subtle">
      {t(previewOnly ? "medical.documents.previewMissingFields" : "medical.documents.missingFields", { count: preview.missing_fields.length })}
      <span className="mt-1 block font-medium text-platforma-text">{preview.missing_fields
        .map(field => documentFieldLabel(field, t)).filter(Boolean).join(", ")}</span>
    </p> : null}
    {!version && preview.unknown_fields.length ? <p role="status" className="text-sm text-platforma-subtle">
      {t("medical.documents.unknownFields", { count: preview.unknown_fields.length })}
    </p> : null}
    {inputs.length > 0 && edited === null && <fieldset className="min-w-0 space-y-3" data-testid="consent-visit-fields">
      <legend className="font-semibold">{t("medical.documents.consentDetails")}</legend>
      <p className="text-sm text-platforma-subtle">{t("medical.documents.consentAdvice")}</p>
      {inputs.map(input => <Textarea key={input.block} label={input.label} rows={2} className="min-h-[4.5rem]" maxLength={2000} value={answers[input.block] ?? ""}
        onChange={event => setAnswers({ ...answers, [input.block]: event.target.value })} />)}
      {needsReview && <p className="text-sm text-platforma-subtle">{t("medical.documents.consentReview")}</p>}
    </fieldset>}
    {previewOnly ? sheet : <>
      <Textarea label={t("medical.documents.text")} value={text} rows={14} maxLength={131072}
        onChange={event => setEdited(event.target.value === filled.text ? null : event.target.value)} />
      {preview.document_layout && !structured &&
        <p className="text-sm text-platforma-subtle">{t("medical.editor.correctionNote")}</p>}
      <details className="rounded-control border border-platforma-border">
        <summary className="platforma-focus-ring cursor-pointer px-3 py-3 font-medium">{t("medical.templateStarters.preview")}</summary>
        {sheet}
      </details>
      <Textarea label={t("medical.templates.reason")} value={reason} rows={2} maxLength={2000} onChange={event => setReason(event.target.value)} />
    </>}
  </MedicalRoleCommand>;
}
