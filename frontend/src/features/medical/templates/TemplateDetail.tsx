import { useCallback, useEffect, useRef, useState } from "react";
import type { commonTemplatesApi, TemplateRow, TemplateVersion, TemplateVersionRow } from "../../../api/medicalTemplates";
import { getApiErrorMessage } from "../../../api/client";
import { Button } from "../../../components/ui/Button";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { useI18n } from "../../../lib/i18n";
import { medicalRoleDenied } from "../roles/useMedicalRolePage";
import { TemplateEditor } from "./TemplateEditor";
import { TemplateVersionBody } from "./TemplateVersionBody";
import { TemplateClassificationSummary } from "./TemplateClassification";
import { TemplateAvailabilityDetail } from "./TemplateAvailability";
import { TemplateReviewStatus, TemplateSubmit } from "./TemplateReview";
import { TemplateDocx } from "./TemplateDocx";

export function TemplateDetail({ businessId, row, canUpdate, canCreate, canManage, archived, readOnly, control, api }: {
  canCreate: boolean; canManage: boolean; archived: boolean; readOnly: boolean;
  api: typeof commonTemplatesApi;
  businessId: number; row: TemplateRow; canUpdate: boolean;
  control: Parameters<typeof TemplateEditor>[0]["control"];
}) {
  const { t } = useI18n();
  const [versionId, setVersionId] = useState(row.version_id);
  const [version, setVersion] = useState<TemplateVersion | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const [editing, setEditing] = useState(false);
  const [copying, setCopying] = useState(false);
  const [managing, setManaging] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  useEffect(() => {
    const controller = new AbortController(); setVersion(null); setError(null);
    const read = readOnly ? api.catalogVersion : api.version;
    void read(businessId, versionId, controller.signal).then(value => { if (!controller.signal.aborted) setVersion(value); })
      .catch(cause => { if (!controller.signal.aborted) { if (medicalRoleDenied(cause)) control.onDenied(cause); else setError(cause); } });
    return () => controller.abort();
  }, [api, businessId, versionId, attempt, control.onDenied, readOnly]);
  if (error) return <ErrorState inFlow message={getApiErrorMessage(error)} action={<Button onClick={() => setAttempt(value => value + 1)}>{t("common.retry")}</Button>} />;
  if (!version) return <LoadingState />;
  if (managing) return <TemplateAvailabilityDetail archive businessId={businessId} row={row} control={control} />;
  if (copying) return <TemplateEditor api={api} version={null} businessId={businessId} control={control}
    initial={{ title: t("medical.catalog.copyTitle", { title: version.template.title }).slice(0, 255),
      text: version.template.text, layout: version.layout, metadata: version.metadata }} />;
  if (editing) return <TemplateEditor api={api} version={version} businessId={businessId} control={control} />;
  return <div className="space-y-4">
    <h2 className="break-words text-base font-semibold">{version.template.title}</h2>
    <p className="text-sm text-platforma-subtle">{t("medical.templates.version", { revision: version.revision })}</p>
    <TemplateVersionBody key={version.version_id} version={version} />
    <TemplateReviewStatus review={readOnly && version.review ? { ...version.review, decision_reason: "" } : version.review} />
    <TemplateClassificationSummary value={version.metadata} />
    {version.library_source ? <p className="text-sm text-platforma-subtle">
      {t("medical.catalog.source")} · {t(`medical.catalog.name.${version.library_source.code}`)} · {version.library_source.language.toUpperCase()} · {t("medical.templates.version", { revision: version.library_source.revision })}
    </p> : null}
    {archived ? <p className="text-sm font-semibold">{t("medical.catalog.archived")}</p> : null}
    {readOnly ? null : <>
    <TemplateDocx key={version.version_id} businessId={businessId} versionId={version.version_id} onDenied={control.onDenied} />
    {version.reason ? <p className="whitespace-pre-wrap break-words text-sm">{t("medical.templates.reason")}: {version.reason}</p> : null}
    <div className="flex flex-wrap gap-2">
    {!submitting && !archived && canUpdate && version.revision === version.current_revision ? <Button onClick={() => setEditing(true)}>{t(version.review ? "medical.templates.newVersion" : "medical.templates.edit")}</Button> : null}
    {!archived && canUpdate && version.revision === version.current_revision && !version.review ?
      submitting ? <TemplateSubmit submit={api.submit} key={version.version_id} businessId={businessId} versionId={version.version_id} control={control} /> :
        <Button onClick={() => setSubmitting(true)}>{t("medical.templates.submit")}</Button> : null}
    {!submitting && !archived && canCreate ? <Button variant="secondary" onClick={() => setCopying(true)}>{t("medical.catalog.copy")}</Button> : null}
    {!submitting && canManage && version.revision === version.current_revision ? <Button variant="secondary" onClick={() => setManaging(true)}>{t(archived ? "medical.catalog.restore" : "medical.catalog.archiveAction")}</Button> : null}
    </div>
    {!submitting ? <TemplateHistory api={api} businessId={businessId} templateId={row.template_id} onSelect={setVersionId} onDenied={control.onDenied} /> : null}
    </>}
  </div>;
}

function TemplateHistory({ businessId, templateId, onSelect, onDenied, api }: {
  api: typeof commonTemplatesApi;
  businessId: number; templateId: number; onSelect: (id: number) => void; onDenied: (cause: unknown) => void;
}) {
  const { t } = useI18n();
  const [rows, setRows] = useState<TemplateVersionRow[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const request = useRef<AbortController | null>(null);
  const load = useCallback(async (before?: number) => {
    request.current?.abort(); const controller = new AbortController(); request.current = controller;
    setLoading(true); setError(null);
    try {
      const page = await api.history(businessId, templateId, before, controller.signal);
      if (!controller.signal.aborted) { setRows(previous => before ? [...previous, ...page.results] : page.results); setCursor(page.next_before_revision); }
    } catch (cause) { if (!controller.signal.aborted) { if (medicalRoleDenied(cause)) onDenied(cause); else setError(cause); } }
    finally { if (!controller.signal.aborted) setLoading(false); }
  }, [api, businessId, templateId, onDenied]);
  useEffect(() => { void load(); return () => request.current?.abort(); }, [load]);
  return <section className="space-y-2" aria-label={t("medical.templates.history")}>
    <h3 className="text-base font-semibold">{t("medical.templates.history")}</h3>
    <div className="flex flex-wrap gap-2">{rows.map(row => <Button key={row.version_id} variant="secondary" onClick={() => onSelect(row.version_id)}>{t("medical.templates.version", { revision: row.revision })}</Button>)}</div>
    {loading ? <LoadingState /> : null}
    {error ? <ErrorState inFlow message={getApiErrorMessage(error)} action={<Button onClick={() => void load()}>{t("common.retry")}</Button>} /> : null}
    {cursor && !error ? <Button variant="secondary" disabled={loading} onClick={() => void load(cursor)}>{t("medical.templates.more")}</Button> : null}
  </section>;
}
