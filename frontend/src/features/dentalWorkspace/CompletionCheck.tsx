import { CircleCheck, ClipboardList, FileText, Info, Pencil } from "lucide-react";
import { useContext, useId, useState, type FormEvent, type ReactNode } from "react";
import type { AppointmentClinicalContext, ClinicalContent, ClinicalField, EncounterCompletion } from "../../api/medicalClinical";
import { useI18n } from "../../lib/i18n";
import { Field } from "./controls";
import { Banner, Button, LinkBtn, Row, Sheet } from "./elements";
import { examLabel, provisionalGaps } from "./ExamFields";
import { useVisitLabels } from "./visitContext";
import { VisitScope } from "./VisitScope";

export type CompletionDraft = {
  content: ClinicalContent; revision: number; dirty: boolean; saving: boolean; conflict: boolean; error?: string;
  save: () => Promise<boolean>; reload: () => void;
};

export function CompletionCheck({ draft, context, value, error, conflict, pending, printPending, printCheck,
  reason, setReason, onBack, refresh, complete, openDocument }: {
  draft: CompletionDraft; context: AppointmentClinicalContext; value: EncounterCompletion | null;
  error?: string; conflict: boolean; pending: boolean; printPending: boolean; printCheck?: (guard: (action: () => void) => void, refresh: ReactNode) => ReactNode;
  reason: string; setReason: (value: string) => void; onBack: (field?: ClinicalField) => void;
  refresh: () => void; complete: (event: FormEvent) => Promise<void>; openDocument?: (target: boolean | number) => void;
}) {
  const page = useContext(VisitScope)!;
  const { t } = useI18n();
  const d = (key: string) => t(`dental.page.${key}`);
  const { date, interval } = useVisitLabels(page.zone);
  const [discard, setDiscard] = useState<{ action: () => void }>();
  const form = useId();
  const busy = pending || draft.saving;
  const close = (action: () => void) => {
    if (busy) return;
    if (reason || action === draft.reload && draft.dirty) setDiscard({ action });
    else action();
  };
  const cancel = () => close(() => onBack());
  const outdated = draft.conflict || (value && value.revision !== draft.revision);
  const missing = draft.dirty ? provisionalGaps(draft.content) : value?.missing_fields ?? [];
  const unavailable = value?.documents.filter(document => !document.ready) ?? [];
  const blocked = !!missing.length || !!unavailable.length;
  const review = value && !outdated && !conflict;
  const docAction = (id: number | null) => openDocument ? () => close(() => openDocument(id ?? true)) : undefined;
  const navigate = missing.length ? () => close(() => onBack(missing[0])) :
    unavailable.length ? docAction(unavailable[0].version_id) : undefined;
  const save = async () => {
    if (!busy && !outdated && !conflict && await draft.save()) refresh();
  };
  const ready = review && value.ready && !blocked && !draft.dirty && context.actions.complete;
  const reload = outdated ? () => close(draft.reload) : refresh;
  const retry = <LinkBtn disabled={busy} onClick={refresh}>{d("finishRefresh")}</LinkBtn>;
  return <Sheet title={d("closeVisit")} pending={busy} onClose={cancel}
    desc={[context.patient.full_name, "№ " + context.appointment.id, date(page.visit.start_at) + ", " + interval(page.visit)].join(" / ")}
    footer={<><Button onClick={cancel} disabled={busy}>{t("common.cancel")}</Button>
      {outdated || conflict || !value && error
        ? <Button kind="primary" disabled={busy} onClick={reload}>{t("medical.clinical.reload")}</Button>
        : review && (blocked && navigate ? <Button kind="primary" onClick={navigate} disabled={busy}>{d("fillFirst")}</Button>
          : draft.dirty ? <Button kind="primary" disabled={busy || !context.actions.save_draft} onClick={() => void save()}>
              {draft.saving ? d("examSaving") : d("saveExam")}
            </Button>
          : ready ? <Button type="submit" form={form} kind="primary" disabled={busy || printPending || value.early && !reason.trim()}>
              {t("medical.completion.title")}
            </Button> : null)}
    </>}>
    <div className="stack" data-testid="encounter-completion">
      {(error || draft.error || outdated) && <Banner role="alert" kind="alert"
        title={outdated ? d("finishLost") : draft.error || error} />}
      {!value && !error && <p role="status">{t("common.loading")}</p>}
      {review && <>
        {blocked ? <><Banner icon={ClipboardList} kind="warn" title={d("beforeFinish")} desc={d("fillHint")} />
          <div>
            {missing.map(key => <Row key={key} icon={Pencil} label={t(examLabel(key))}
              onClick={busy ? undefined : () => close(() => onBack(key))} />)}
            {unavailable.map(item => <Row key={item.kind_id} label={item.name} icon={FileText}
              detail={t("medical.completion.documentMissing")} onClick={busy ? undefined : docAction(item.version_id)} />)}
          </div>
        </> : draft.dirty ? <Banner kind="warn" icon={Info} title={d("saveNeeded")} desc={d("savePrompt")} />
          : ready ? <form id={form} className="stack" onSubmit={event => void complete(event)}>
            <Banner kind="ok" icon={CircleCheck} title={d("canFinish")}
              desc={t("dental.page.finishPrompt", { rev: value.revision })} />
            {value.early && <Field label={t("medical.completion.earlyReason")} required maxLength={500}
              value={reason} onChange={setReason} disabled={busy} hint={d("finishEarly")} />}
          </form> : <Banner kind="warn" title={t("medical.completion.missing")} />}
        {value.documents.filter(item => item.ready).map(item => <Row key={item.kind_id} icon={FileText}
          label={item.name} detail={t("medical.completion.documentReady")} />)}
        {draft.dirty && blocked && context.actions.save_draft &&
          <LinkBtn disabled={busy} onClick={() => void save()}>{d("saveExam")}</LinkBtn>}
        {printCheck ? printCheck(close, retry) : retry}
      </>}
    </div>
    {discard && <Sheet title={discard.action === draft.reload ? t("medical.clinical.discard") : d("discardReason")}
      onClose={() => setDiscard(undefined)} footer={<>
        <Button onClick={() => setDiscard(undefined)}>{t("medical.clinical.continueEditing")}</Button>
        <Button kind="primary" onClick={discard.action}>{t("medical.clinical.leaveUnsaved")}</Button>
      </>}><p>{t("medical.page.unsaved")}</p></Sheet>}
  </Sheet>;
}
