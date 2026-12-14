import { AlertCircle, ClipboardCheck, ChevronRight, FileText, Plus, Save, SquarePen, Undo2 } from "lucide-react";
import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useLocation } from "react-router";
import { clinicalFields, type AppointmentClinicalContext, type ClinicalContent, type ClinicalField } from "../../api/medicalClinical";
import { useCrmConfirm } from "../../components/actions/useCrmConfirm";
import { Modal } from "../../components/ui/Modal";
import { Button as DialogAction } from "../../components/ui/Button";
import { useI18n } from "../../lib/i18n";
import { DraftRevisionHistory } from "../medical/ClinicalHistory";
import { ClinicalPlanSteps } from "../medical/ClinicalPlanSteps";
import { ClinicalPageSlots } from "../medical/clinicalPageSlots";
import { AppointmentTreatmentTable } from "../medical/AppointmentTreatmentTable";
import { ExamFields, examLabel, InlineField, inlineFields } from "./ExamFields";
import { Banner, Block, Button, Head, LinkBtn, Row } from "./elements";
import { useVisitLabels } from "./visitContext";
import { VisitScope } from "./VisitScope";

type Overlay = { kind: "details"; focus: ClinicalField } |
  { kind: "steps" | "reports"; edit: ClinicalContent; step?: string };
type Props = {
  context: AppointmentClinicalContext; content: ClinicalContent; baseline: ClinicalContent;
  revision: number; versionId: number; dirty: boolean; pending: boolean; blocked: boolean;
  conflict: boolean; saved: boolean; error?: string; save: () => Promise<boolean>;
  change: (next: ClinicalContent) => void; reload: () => void; onDenied: (cause: unknown) => void;
  startCompletion: () => void; onEditor: (open: boolean) => void;
  jump: { field: ClinicalField } | null;
  chart?: ReactNode; orders?: ReactNode; extra?: ReactNode;
  reports: (value: ClinicalContent, update: (next: ClinicalContent) => void) => ReactNode;
};

const details: ClinicalField[] = ["anamnesis", "allergies", "contraindications", "examination"];
export function ActiveExam(props: Props) {
  const { context, content, dirty, saved, pending, blocked, conflict, error, save, change, jump, onEditor } = props;
  const { t } = useI18n();
  const d = (key: string) => t(`dental.page.${key}`);
  const slots = useContext(ClinicalPageSlots);
  const page = useContext(VisitScope)!;
  const { clock } = useVisitLabels(page.zone);
  const confirm = useCrmConfirm();
  const { hash } = useLocation();
  const [overlay, setOverlay] = useState<Overlay>();
  const [revisions, setRevisions] = useState(false);
  const [treatment, setTreatment] = useState(false);
  const disabled = blocked || pending;
  const readOnly = !context.actions.save_draft || conflict;
  const steps = content.plan_steps ?? [];
  const scope = { business_id: context.business_id, patient_id: context.patient.id,
    appointment_id: context.appointment.id, encounter_id: context.encounter!.id };
  const show = (focus: ClinicalField = "anamnesis") => setOverlay({ kind: "details", focus });
  const close = () => setOverlay(undefined);
  const opened = !!overlay || treatment || revisions;
  useEffect(() => { onEditor(opened); return () => onEditor(false); }, [opened, onEditor]);
  const activeJump = useRef(jump);
  useEffect(() => {
    const key = activeJump.current !== jump ? jump?.field : clinicalFields.find(field => hash === "#clinical-field-" + field);
    activeJump.current = jump;
    if (!key) return;
    const task = requestAnimationFrame(() => {
      const input = document.getElementById("clinical-field-" + key);
      if (!inlineFields.includes(key) || !input) return show(key);
      input.focus({ preventScroll: true });
      input.scrollIntoView({ block: "center" });
    });
    return () => cancelAnimationFrame(task);
  }, [hash, jump]);

  function editSteps(existing?: string) {
    if (disabled) return;
    if (existing || readOnly) return setOverlay({ kind: "steps", step: existing, edit: content });
    const id = crypto.randomUUID();
    const edit = { ...content, plan_steps: [...steps, { id, description: "" }], not_applicable: { ...content.not_applicable } };
    delete edit.not_applicable.plan;
    setOverlay({ kind: "steps", step: id, edit });
  }
  const field = (key: ClinicalField) => <InlineField field={key} content={content} expand={show}
    change={change} readOnly={readOnly} disabled={disabled} />;
  const saveAction = context.actions.save_draft && <Button icon={Save} title={dirty ? t("medical.clinical.save") : d("viewVersions")}
    disabled={disabled || conflict || opened} onClick={() => dirty ? void save() : setRevisions(true)}>
    {pending ? d("examSaving") : t(dirty ? "common.save" : "common.saved")}
  </Button>;
  const finishAction = context.actions.complete && <Button icon={ClipboardCheck} kind="primary" disabled={disabled || conflict || opened}
    onClick={props.startCompletion}>{t("medical.completion.title")}</Button>;

  return <>
    {slots?.save ? createPortal(saveAction, slots.save) : saveAction}
    {slots?.completion ? createPortal(finishAction, slots.completion) : finishAction}
    {saved && <span className="sr-only" role="status">{dirty ? d("examNewer") : t("common.saved")}</span>}
    {!context.actions.save_draft && <Banner title={t("medical.clinical.readOnly")} />}
    {error && <Banner role="alert" kind="alert" icon={AlertCircle} title={d("examSaveError")}
      desc={(conflict ? t("medical.clinical.conflict") : error) + " " + d("examSaveHint")}>
      {conflict ? <Button disabled={disabled} onClick={async () => {
        if (!dirty || await confirm(t("medical.clinical.discard"))) props.reload();
      }}>{t("medical.clinical.reload")}</Button> :
        <Button disabled={disabled || !dirty} onClick={() => void save()}>{t("common.retry")}</Button>}
    </Banner>}
    <Block className="exam-form">
      <Head title={t("medical.page.exam")}>
        {context.encounter?.started_at && <span className="date-label">{t("dental.page.examStarted", { time: clock(context.encounter.started_at) })}</span>}
        <LinkBtn icon={SquarePen} onClick={() => show()} disabled={disabled}>{d("allFields")}</LinkBtn>
      </Head>
      {field("complaints")}
      <div className="inline-facts">{details.map(key => {
        const value = content[key] || content.not_applicable?.[key];
        return <button type="button" key={key} disabled={disabled} onClick={() => show(key)}>
          <span>{t(examLabel(key))}</span><strong className={value ? "" : "unfilled"}>
            {value || (readOnly ? d("notSpecified") : d("examUnset"))}
          </strong><ChevronRight size={15} aria-hidden />
        </button>;
      })}</div>
    </Block>
    {props.chart}
    <Block className="exam-form">
      <Head title={d("diagnosisCare")} />
      {field("diagnosis")}
      <AppointmentTreatmentTable compact context={context} content={content} versionId={dirty || pending || conflict ? undefined : props.versionId}
        onChange={change} onDenied={props.onDenied} disabled={disabled} readOnly={readOnly} onEditor={setTreatment} />
      <div className="spread"><h3>{d("careSteps")}</h3>
        {!readOnly && <LinkBtn icon={Plus} disabled={disabled || steps.length >= 100}
          onClick={() => editSteps()}>{t("medical.page.addPlanStep")}</LinkBtn>}
      </div>
      {steps.map((step, i) => <Row key={step.id}
        label={step.description || step.visit_step?.service_name || t("dental.page.reviewStep", { n: i + 1 })}
        detail={[step.teeth?.length && t("dental.page.stepsTeeth", { teeth: step.teeth.join(", ") }),
          step.description && step.visit_step?.service_name].filter(Boolean).join(" / ")}
        onClick={disabled ? undefined : () => editSteps(step.id)} />)}
      {field("plan")}
      {props.orders}
      {field("recommendations")}{field("epicrisis")}
      <div className="spread">
        <LinkBtn icon={FileText} disabled={disabled} onClick={() => setOverlay({ kind: "reports", edit: content })}>{d("formFields")}</LinkBtn>
        {dirty && !conflict && <LinkBtn icon={Undo2} disabled={disabled}
          onClick={async () => { if (await confirm(t("medical.clinical.discard"))) change(props.baseline); }}>
          {d("discardChanges")}
        </LinkBtn>}
      </div>
    </Block>
    {props.extra}
    {revisions && <Modal open fitVisualViewport backdropClassName="pv-shade" className="pv-dialog pv-wide" onClose={() => setRevisions(false)} title={t("medical.clinical.revisions")} size="lg">
      <DraftRevisionHistory encounterId={scope.encounter_id} scope={{ business_id: scope.business_id,
        patient_id: scope.patient_id, appointment_id: scope.appointment_id }} onDenied={props.onDenied} />
    </Modal>}
    {overlay?.kind === "details" && <ExamFields visit={context.appointment.id} focus={overlay.focus}
      content={content} change={change} readOnly={readOnly} disabled={disabled} close={close} />}
    {overlay && overlay.kind !== "details" && <Modal open fitVisualViewport backdropClassName="pv-shade"
      className={overlay.kind === "steps" ? "pv-dialog" : "pv-dialog pv-wide"} title={d(overlay.kind === "steps" ? "careSteps" : "formFields")}
      size="lg" closeOnBackdrop={false} onClose={close} footer={<>
        <DialogAction variant="secondary" type="button" onClick={close}>{t(readOnly ? "common.close" : "common.cancel")}</DialogAction>
        {!readOnly && <DialogAction type="submit" form="exam-extra-fields" disabled={disabled}>{d("apply")}</DialogAction>}
      </>}>
      <form id="exam-extra-fields" className="space-y-4" autoComplete="off" onSubmit={event => {
        if (event.currentTarget !== event.target) return;
        event.preventDefault();
        if (!readOnly && !disabled) { change(overlay.edit); close(); }
      }}>
        {overlay.kind === "reports" ? props.reports(overlay.edit, edit => setOverlay({ ...overlay, edit }))
          : <ClinicalPlanSteps content={overlay.edit} initialStep={overlay.step} onChange={edit => setOverlay({ ...overlay, edit })}
              disabled={disabled} readOnly={readOnly} planAccess={{ scope, onDenied: props.onDenied }}
              bookingAccess={{ context, revision: props.revision, onReload: props.reload, onDenied: props.onDenied,
                unsaved: dirty || JSON.stringify(overlay.edit) !== JSON.stringify(content) }} />}
      </form>
    </Modal>}
  </>;
}
