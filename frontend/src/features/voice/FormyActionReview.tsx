import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { ArrowUpRight, Check } from "lucide-react";
import type { AgentTurn, FormyClarification } from "../../api/aiConversations";
import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { useI18n } from "../../lib/i18n";
import { useDentalWorkspace, usePatientRoute } from "../medical/PatientWorkspaceScope";
import { formatFormyDate, formatFormyDatesInText } from "./formyDates";

export function FormyRecordLink({ to, children }: { to: string; children: ReactNode }) {
  return <Link to={to} className="platforma-focus-ring inline-flex min-h-8 max-w-full items-center gap-1 rounded-control text-brand-700 underline underline-offset-4 [@media(pointer:coarse)]:min-h-11">
    <span className="min-w-0 break-words">{children}</span><ArrowUpRight size={14} className="shrink-0" aria-hidden="true" />
  </Link>;
}

export function FormyClarificationCard({ data, busy, timeZone, choose }: { data: FormyClarification; busy: boolean;
  timeZone: string; choose?: (label: string, index: number) => void }) {
  const { t } = useI18n();
  const patientRoute = usePatientRoute();
  const summary = data.summary;
  const subject = data.subject;
  return <section aria-label={t("voice.action.clarification")} className="space-y-2.5 border-l-2 border-platforma-border pl-3">
    {summary?.client && <p className="font-medium">{summary.client_id
      ? <FormyRecordLink to={patientRoute(`/app/clients/${summary.client_id}`)}>{summary.client}</FormyRecordLink> : summary.client}</p>}
    {subject && <p className="font-medium"><FormyRecordLink to={subject.entity === "tasks" ? `/app/tasks?task=${subject.id}` : `/app/appointments/${subject.id}`}>
      {subject.label}</FormyRecordLink></p>}
    {summary && [summary.when, summary.service, summary.specialist, summary.branch].some(Boolean) && <p className="text-platforma-subtle">
      {[summary.when, summary.service, summary.specialist, summary.branch].filter(Boolean).join(" · ")}</p>}
    <p role={choose ? "status" : undefined} className="font-medium">{formatFormyDatesInText(data.question, timeZone)}</p>
    {choose && data.options.length > 0 && <ul className="flex flex-wrap gap-2" aria-label={t("voice.action.options")}>
      {data.options.map(({ index, label }) => <li className="max-w-full" key={index}>
        <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => choose(label, index)}
          className="h-auto min-h-9 text-start whitespace-normal break-words [@media(pointer:coarse)]:min-h-11">{label}</Button>
      </li>)}
    </ul>}
    {choose && data.more && <p className="text-xs text-platforma-subtle">{t("voice.action.otherOption")}</p>}
  </section>;
}

const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const string = (value: unknown) => typeof value === "string" ? value : "";

type Action = AgentTurn["actions"][number];
type ReviewKind = "book" | "move" | "createTask" | "taskDeadline";

export function formyReviewKind(turn: AgentTurn): ReviewKind | undefined {
  if (turn.actions.length !== 1) return;
  const action = turn.actions[0];
  const { entity, values, action: transition, preview } = action.input_json;
  if (entity === "appointments" && action.tool_name === "crm_schedule" && !object(values).plan &&
      Array.isArray(object(preview).visits) && (object(preview).visits as unknown[]).length === 1) return "book";
  if (entity === "appointments" && action.tool_name === "crm_transition" && transition === "reschedule") return "move";
  if (entity === "tasks" && action.tool_name === "crm_create") return "createTask";
  if (entity === "tasks" && action.tool_name === "crm_update" && "due_at" in object(values)) return "taskDeadline";
}

function DetailRows({ rows }: { rows: { label: string; content: ReactNode }[] }) {
  return <dl className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-3 gap-y-1.5 break-words">
    {rows.map(({ label, content }) => <div key={label} className="contents">
      <dt className="text-platforma-subtle">{label}</dt><dd className="min-w-0">{content}</dd>
    </div>)}
  </dl>;
}

export function FormyActionReview({ kind, action, timeZone, pending, discarded, canExecute, busy, showBookingWindow, onAction, callbackContext = false }: {
  kind: ReviewKind; action: Action; timeZone: string; pending: boolean; discarded: boolean; canExecute: boolean; busy: boolean;
  showBookingWindow: boolean; onAction: (kind: "confirm" | "cancel") => void; callbackContext?: boolean;
}) {
  const { t } = useI18n();
  const patientRoute = usePatientRoute();
  const [windowOpen, setWindowOpen] = useState(pending && showBookingWindow);
  const patientLabel = t(useDentalWorkspace() ? "medical.booking.contactRole.patient" : "aiCRM.field.client");
  const preview = object(action.input_json.preview);
  const fields = object(action.input_json.values);
  const before = object(action.input_json.before);
  const record = object(action.output_json.record);
  const done = action.status === "executed";
  const book = kind === "book";
  const move = kind === "move";
  const schedule = book || move;
  const zone = action.review?.timezone || timeZone;
  const date = (value: unknown) => typeof value === "string" ? formatFormyDate(value, zone) : t("voice.action.noDeadline");
  const visit = book && Array.isArray(preview.visits) ? object(preview.visits[0]) : {};
  const savedVisit = book && Array.isArray(action.output_json.records)
    ? action.output_json.records.map(object).find(row => row.entity === "appointments") : undefined;
  const target = (book ? savedVisit?.entity_id : action.output_json.entity_id || action.input_json.entity_id);
  const name = schedule ? string(preview.client_name) : string(record.title || before.title || fields.title);
  const title = t(discarded ? "voice.proposalDiscarded" : `voice.action.${kind}.${done ? "done" : "title"}`);
  const link = typeof target === "number" ? schedule ? `/app/appointments/${target}` : `/app/tasks?task=${target}` : undefined;
  const subject = schedule && !done && typeof preview.client_id === "number"
    ? <FormyRecordLink to={patientRoute(`/app/clients/${preview.client_id}`)}>{name}</FormyRecordLink>
    : link && (done || !schedule) ? <FormyRecordLink to={link}>{name || t(schedule ? "calendar.card.openVisit" : "tasks.title")}</FormyRecordLink>
      : name;
  const reviewValue = (field: string, value: unknown, side: "values" | "before") => {
    if (field.endsWith("_at")) return date(value);
    if (typeof value === "number") return action.review?.[side][field] || t("aiCRM.referenceUnavailable");
    if (field === "priority" && typeof value === "string") return t(`taskWorkspace.priority.${value}`);
    return typeof value === "string" && value ? value : "—";
  };
  const rows = book ? [
    ...(!done ? [{ label: patientLabel, content: subject }] : []),
    { label: t("voice.action.visitTime"), content: date(visit.start_at) },
    ...[["service", visit.service_name], ["resource", visit.resource_name], ["branch", visit.branch_name]]
      .filter(([, value]) => Boolean(value)).map(([field, value]) => ({ label: t(`aiCRM.field.${field}`), content: string(value) })),
  ] : move ? [
    { label: t("voice.action.before"), content: date(before.start_at) },
    { label: t("voice.action.newTime"), content: date(fields.start_at) },
    ...(fields.resource !== undefined ? [{ label: t("aiCRM.field.resource"), content: <>{reviewValue("resource", before.resource, "before")} → {reviewValue("resource", fields.resource, "values")}</> }] : []),
    ...(action.input_json.reason ? [{ label: t("aiCRM.field.reason"), content: string(action.input_json.reason) }] : []),
  ] : [
    ...(kind === "taskDeadline" ? [{ label: t("voice.action.before"), content: date(before.due_at) },
      { label: t("voice.action.newDeadline"), content: date(fields.due_at) }] : []),
    ...Object.entries(fields).filter(([field]) => !(kind === "createTask" && (
      field === "title" || (callbackContext && (field === "appointment" || field === "conversation"))
    )) && !(kind === "taskDeadline" && field === "due_at")).map(([field, value]) => ({
      label: t(`aiCRM.field.${field}`),
      content: field === "client" && typeof value === "number" && action.review?.values.client
        ? <FormyRecordLink to={patientRoute(`/app/clients/${value}`)}>{action.review.values.client}</FormyRecordLink>
        : <>{field in before && <>{reviewValue(field, before[field], "before")} → </>}{reviewValue(field, value, "values")}</>,
    })),
  ];
  const confirm = () => onAction("confirm");
  const actions = <div className="flex flex-wrap items-center gap-2">
    <Button type="button" onClick={confirm} disabled={busy || !canExecute}>{t(`voice.action.${kind}.confirm`)}</Button>
    <Button type="button" variant="ghost" onClick={() => { setWindowOpen(false); onAction("cancel"); }} disabled={busy}>{t("common.cancel")}</Button>
  </div>;
  const bookingInWindow = book && pending && windowOpen;
  return <section aria-label={title} data-testid={`formy-action-${kind}`} className="space-y-2.5 border-l-2 border-platforma-border pl-3">
    <h3 className="flex items-center gap-2 font-semibold" role="status">{done && <Check size={16} className="shrink-0 text-brand-700" aria-hidden="true" />}{title}</h3>
    {!book || done ? <div className="font-medium">{subject}</div> : null}
    {move && !done && link && <FormyRecordLink to={link}>{t("calendar.card.openVisit")}</FormyRecordLink>}
    {bookingInWindow ? <><div>{subject}</div><p>{[date(visit.start_at), visit.branch_name].filter(Boolean).join(" · ")}</p></>
      : (rows.length > 0 && (!done || schedule || kind === "taskDeadline")) && <DetailRows rows={rows} />}
    {pending && (book && windowOpen
      ? <p className="text-platforma-subtle">{t("voice.action.book.reviewWindow")}</p> : actions)}
    {pending && book && !windowOpen && <Button type="button" variant="secondary" size="sm" disabled={busy || !canExecute}
      onClick={() => setWindowOpen(true)}>{t("voice.action.book.openWindow")}</Button>}
    {book && pending && windowOpen && <Modal open title={t("voice.action.book.windowTitle")} onClose={() => { if (!busy) setWindowOpen(false); }}
      closeOnBackdrop={false} size="md" footer={actions} testId="formy-booking-review" backdropClassName="formy-booking-review-backdrop">
      <DetailRows rows={rows.map(row => row.label === patientLabel ? { ...row, content: name } : row)} />
    </Modal>}
  </section>;
}
