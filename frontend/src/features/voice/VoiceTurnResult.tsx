import { Link } from "react-router";
import { usePatientRoute } from "../medical/PatientWorkspaceScope";
import type { AgentTurn } from "../../api/aiConversations";
import { Button } from "../../components/ui/Button";
import { useI18n } from "../../lib/i18n";
import { hasPermission } from "../../lib/permissions";
import { routeMetadata } from "../../app/routeMetadata";
import type { Id } from "../../types";
import { useAuth } from "../auth/AuthProvider";
import { FormySchedule } from "./FormySchedule";
import { FormyList } from "./FormyList";
import { VisitReportCard } from "./VisitReportCard";
import { ShiftHandoffCard } from "./ShiftHandoffCard";
import { FormyCloudSpeak } from "./FormyCloudSpeak";
import { FormyMessageTime } from "./FormyMessageTime";
import { reviewValue } from "../assistant/reviewValue";
import { formatFormyDate, formatFormyDatesInText } from "./formyDates";
import { formyTurnRecovery } from "./formyTurnRecovery";
import { FormyActionReview, FormyClarificationCard, FormyRecordLink, formyReviewKind } from "./FormyActionReview";

const paths: Record<string, [string, string]> = { clients: ["clients", "client"], tasks: ["tasks", "task"], appointments: ["calendar", "appointment"] };
const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const printable = (value: unknown) => value == null || value === "" ? "—" : typeof value === "object" ? JSON.stringify(value) : String(value);

export function VoiceTurnResult({ turn, timeZone, businessId, busy, canExecute, onAction, onShiftSource, recoveryLink, readOnly = false, recoveryOnly = false, compact = false, speechConversation, speechVisible = true, onChoice, showBookingWindow = false }: {
  turn: AgentTurn; timeZone: string; busy: boolean; canExecute: boolean; onAction: (kind: "confirm" | "cancel" | "retry") => void;
  businessId?: Id; onShiftSource?: () => void; recoveryLink?: { to: string; label: string }; readOnly?: boolean; recoveryOnly?: boolean; compact?: boolean;
  speechConversation?: string; speechVisible?: boolean;
  onChoice?: (label: string, index: number) => void; showBookingWindow?: boolean;
}) {
  const { t, language } = useI18n();
  const { user } = useAuth();
  const patientPath = usePatientRoute();
  const canOpenService = businessId != null && hasPermission(user, businessId, "clinic_services", "view");
  const visitLabel = (record: Record<string, unknown>, zone: string) => [record.service_name, record.resource_name, record.branch_name,
    typeof record.start_at === "string" ? formatFormyDate(record.start_at, zone) : null].filter(Boolean).join(" · ");
  if (turn.redacted) return <p role="status" className="text-sm text-platforma-subtle">{t("agentChat.redacted")}</p>;
  const pending = turn.status === "awaiting_confirmation";
  const superseded = turn.status === "superseded";
  const discarded = turn.status === "cancelled" && turn.actions.length > 0
    && turn.actions.every(action => action.status === "rejected");
  const identityReview = pending && turn.actions.some(action => action.tool_name === "crm_create" && action.input_json.entity === "clients"
    || action.tool_name === "crm_schedule" && !object(object(action.input_json.values).client).id);
  const taskReview = pending && turn.actions.length === 1
    && turn.actions.some(action => action.tool_name === "crm_create" && action.input_json.entity === "tasks");
  const reviewCopy = turn.actions.length > 1 ? "voice.reviewActions"
    : identityReview ? "voice.reviewIdentity" : taskReview ? "voice.reviewTask" : "voice.review";
  const processing = ["preparing", "executing"].includes(turn.status);
  const recovery = formyTurnRecovery(turn);
  const inboxLinks = turn.sources.filter(source => source.inbox_conversation_id || source.id === "inbox:attention");
  const sources = turn.sources.filter(source => !source.inbox_conversation_id && source.id !== "inbox:attention");
  const answerTime = compact && (turn.response.trim() || turn.actions.length) && !processing
    ? turn.completed_at || turn.updated_at : null;
  if (turn.schedule) return <div className="min-w-0 space-y-1 text-sm">
    {turn.schedule.changed ? <p role="status">{t("voice.list.changed")}</p> : <FormySchedule page={turn.schedule} turn={turn.id} />}
    <FormyMessageTime date={answerTime} timeZone={timeZone} />
  </div>;
  const canSpeak = speechVisible && speechConversation && turn.speech_language && turn.status === "completed";
  const callback = turn.callback_workflow;
  const callbackCard = callback && <section className="space-y-2" aria-label={t("voice.callback.heading")} data-testid="formy-callback-workflow">
    <h3 className="font-semibold">{t("voice.callback.heading")} · {formatFormyDate(callback.day, callback.timezone)}</h3>
    {callback.visits.length > 0 && <FormyList>
      {callback.visits.map(visit => <li className="py-1" key={visit.id}>
        <FormyRecordLink to={`/app/appointments/${visit.id}`}>
          {formatFormyDate(visit.start_at, callback.timezone)} · {visit.service}
        </FormyRecordLink>
        {visit.branch && <span className="ml-2 text-platforma-subtle">{visit.branch}</span>}
      </li>)}
    </FormyList>}
    {callback.total > callback.visits.length && <p className="text-platforma-subtle">
      {t("voice.callback.partial", { shown: callback.visits.length, total: callback.total })}
    </p>}
    {callback.conversation_id && <FormyRecordLink to={`/app/conversations/${callback.conversation_id}`}>
      {t("voice.callback.openDialog")}
    </FormyRecordLink>}
  </section>;
  const recoveryActions = !readOnly && (recovery.retry || recoveryLink) && <div className="flex flex-wrap items-center gap-2">
    {recovery.retry && <Button variant="secondary" disabled={busy} onClick={() => onAction("retry")}>{t(turn.completed_steps ? "agentChat.retryRemaining" : "common.retry")}</Button>}
    {recoveryLink && <Link className="platforma-focus-ring inline-flex min-h-11 items-center break-words px-2 underline underline-offset-4"
      to={recoveryLink.to} target="_blank" rel="noopener noreferrer">{recoveryLink.label}<span className="sr-only"> {t("voice.recovery.newTab")}</span></Link>}
  </div>;
  if (recoveryOnly && turn.status === "failed") return recoveryActions || null;
  if (superseded || (pending && readOnly)) return <div className="min-w-0 space-y-2 text-sm">
    {callbackCard}
    <p role="status" className="text-platforma-subtle">{t(superseded ? "voice.list.superseded" : "voice.list.pending")}</p>
    <FormyMessageTime date={answerTime} timeZone={timeZone} />
  </div>;
  if (compact && turn.clarification && turn.status === "clarifying") {
    return <div className="min-w-0 space-y-1 text-sm leading-6">
      <FormyClarificationCard data={turn.clarification} timeZone={timeZone} busy={busy} choose={turn.status === "clarifying" && !readOnly ? onChoice : undefined} />
      <FormyMessageTime date={answerTime} timeZone={timeZone} />
    </div>;
  }
  const kind = compact && (pending || discarded || turn.status === "completed") && formyReviewKind(turn);
  if (kind) return <div className="min-w-0 space-y-3 text-sm leading-6">
    {callbackCard}
    <FormyActionReview key={turn.id} kind={kind} action={turn.actions[0]} timeZone={timeZone} pending={pending && !readOnly}
      discarded={discarded} callbackContext={Boolean(callback?.conversation_id)} canExecute={canExecute} busy={busy} showBookingWindow={showBookingWindow} onAction={onAction} />
    <FormyMessageTime date={answerTime} timeZone={timeZone} />
  </div>;
  return <div className="space-y-3 text-sm" aria-live={readOnly ? undefined : "polite"}>
    <p role={readOnly ? undefined : "status"} className={`formy-turn-copy whitespace-pre-wrap break-words leading-6${compact && turn.visit_report ? " font-semibold" : ""}`}><span>{processing ? t(`agentChat.status.${turn.status}`)
      : pending ? t(reviewCopy)
        : turn.status === "cancelled" ? t(discarded ? "voice.proposalDiscarded" : "agentChat.status.cancelled")
          : turn.status === "completed" && turn.actions.length ? t("voice.completed") : formatFormyDatesInText(turn.response, timeZone)}</span>
      {(answerTime || canSpeak) && <span className="formy-reply-end">
        <FormyMessageTime date={answerTime} timeZone={timeZone} />
        {canSpeak && <FormyCloudSpeak key={`${speechConversation}:${turn.id}:${turn.updated_at}`}
          conversation={speechConversation} turn={turn.id} />}
      </span>}
    </p>
    {callbackCard}
    {turn.actions.map(action => {
      const fields = object(action.input_json.values); const before = object(action.input_json.before);
      const record = object(action.output_json.record); const entity = String(action.output_json.entity || action.input_json.entity || "");
      const target = action.output_json.entity_id || action.input_json.entity_id; const route = paths[entity];
      const taskUpdate = entity === "tasks" && action.tool_name === "crm_update";
      const appointmentTransition = entity === "appointments" && action.tool_name === "crm_transition";
      const confirmAppointment = appointmentTransition && action.input_json.action === "confirm";
      const leadStart = entity === "leads" && action.tool_name === "crm_transition" && action.input_json.action === "start";
      const zone = action.review?.timezone || timeZone;
      const visitPreview = object(action.input_json.preview);
      const appointmentTitle = [visitPreview.client_name, visitLabel(visitPreview, zone)].filter(Boolean).join(" · ");
      const displayField = (field: string, value: unknown, side: "values" | "before") => {
        if (typeof value === "string" && (field === "date" || field.endsWith("_date") || field.endsWith("_at"))) {
          return formatFormyDate(value, zone);
        }
        if (taskUpdate && field === "priority" && typeof value === "string") return t(`taskWorkspace.priority.${value}`);
        if (field === "appointment" && typeof value === "number") {
          const visit = turn.actions.find(item => item.input_json.entity === "appointments" && item.input_json.entity_id === value);
          const clientName = object(visit?.input_json.preview).client_name;
          if (typeof clientName === "string" && clientName) return clientName;
        }
        return reviewValue(field, value, side, action.review, language, t("aiCRM.referenceUnavailable"));
      };
      if (action.tool_name === "crm_schedule") {
        const rows = Array.isArray(action.output_json.records) ? action.output_json.records.map(object) : [];
        const preview = object(action.input_json.preview);
        return <section key={action.id} className="space-y-3 border-l-2 border-platforma-border pl-3" aria-label={t("voice.results")}>
          <p className="font-medium">{t(fields.plan ? "voice.planCreated" : "voice.booking")}</p>
          {action.status === "executed" ? <ul className="space-y-3">{rows.map(row => {
            const record = object(row.record); const path = paths[String(row.entity)]; const id = row.entity_id;
            if (!path || typeof id !== "number") return null;
            return <li key={`${row.entity}:${id}`} className="space-y-1">
              <p className="text-xs text-platforma-subtle">{t(row.entity === "appointments" ? "aiCRM.field.appointment" : "aiCRM.field.client")} · {t(row.created ? "voice.created" : "voice.existing")}</p>
              <Link className="platforma-focus-ring block break-words underline underline-offset-4" to={`/app/${path[0]}?${path[1]}=${id}`}>
                {String(record.full_name || visitLabel(record, zone) || t("calendar.card.openVisit"))}</Link>
            </li>;
          })}</ul> : <><dl className="space-y-1">
            <div className="flex flex-wrap gap-x-2"><dt className="text-platforma-subtle">{t("aiCRM.field.full_name")}:</dt><dd className="min-w-0 break-words">{String(preview.client_name || "")}</dd></div>
            {!object(fields.client).id && <div className="flex flex-wrap gap-x-2"><dt className="text-platforma-subtle">{t("aiCRM.field.phone")}:</dt><dd className="min-w-0 break-words">{printable(object(fields.client).phone)}</dd></div>}
          </dl>
            <ul className="space-y-2">{(Array.isArray(preview.visits) ? preview.visits : []).map((visit, index) => <li key={index}>{visitLabel(object(visit), zone)}</li>)}</ul></>}
          {typeof action.output_json.visit_plan_id === "number" && <Link className="platforma-focus-ring inline-flex min-h-9 items-center underline underline-offset-4"
            to={`/app/appointments?view=plans&plan=${action.output_json.visit_plan_id}`}>{t("plans.plan")}</Link>}
        </section>;
      }
      return <section key={action.id} className="space-y-2 border-l-2 border-platforma-border pl-3" aria-label={t("aiCRM.review")}>
        <p className="font-medium">{confirmAppointment ? t("aiCRM.action.confirm")
          : `${t(`aiWorkflow.tool.${action.tool_name}`)} · ${t(`aiWorkflow.source.${entity}`)}`}</p>
        {(pending || discarded) && (action.tool_name === "crm_transition" || taskUpdate) && entity === "tasks" && typeof target === "number" && <Link
          className="platforma-focus-ring block min-h-11 break-words py-2 underline underline-offset-4" to={`/app/tasks?task=${target}`}>
          {String(before.title || t("tasks.title"))}
        </Link>}
        {(pending || discarded) && action.tool_name === "crm_update" && typeof target === "number" && entity === "clients" &&
          <FormyRecordLink to={patientPath(`/app/clients/${target}`)}>{String(before.full_name || t("voice.list.client"))}</FormyRecordLink>}
        {(pending || discarded) && (appointmentTransition || entity === "appointments" && action.tool_name === "crm_update") && <p className="break-words">
          {typeof target === "number" ? <Link className="platforma-focus-ring inline-flex min-h-11 items-center underline"
            to={`/app/appointments/${target}`}>{appointmentTitle || t("calendar.card.openVisit")}</Link> : appointmentTitle}
        </p>}
        {(pending || discarded) && appointmentTransition && action.input_json.action === "confirm"
          && typeof before.status === "string" ? <p>{t(`status.${before.status}`)} → {t("status.confirmed")}</p> : null}
        {leadStart && typeof target === "number" && <Link className="platforma-focus-ring inline-flex min-h-9 items-center underline" to={`/app/leads/${target}`}>{t("voice.list.openLead")}</Link>}
        {leadStart && (pending || discarded) && typeof before.status === "string" && <p>{t(`status.${before.status}`)} → {t("status.in_progress")}</p>}
        {action.status === "executed" && route && typeof target === "number" ? <Link className="platforma-focus-ring break-words underline"
          to={`/app/${route[0]}?${route[1]}=${target}`}>{appointmentTransition ? appointmentTitle || t("calendar.card.openVisit")
            : String(record.full_name || record.title || record.message || t(`aiWorkflow.source.${entity}`))}</Link>
          : <dl className="space-y-1">{Object.entries(fields).map(([field, value]) => <div key={field} className="flex flex-wrap gap-x-2">
            <dt className="text-platforma-subtle">{t(`aiCRM.field.${field}`)}:</dt><dd className="min-w-0 break-words">{field in before ? `${displayField(field, before[field], "before")} → ` : ""}{displayField(field, value, "values")}</dd>
          </div>)}</dl>}
        {action.tool_name === "crm_transition" && action.input_json.action && !confirmAppointment ? <p>{t(`aiCRM.action.${String(action.input_json.action)}`)}</p> : null}
        {action.input_json.reason ? <p className="break-words">{printable(action.input_json.reason)}</p> : null}
      </section>;
    })}
    {turn.visit_report && <VisitReportCard report={turn.visit_report} compact={compact} />}
    {turn.shift_handoff && <ShiftHandoffCard handoff={turn.shift_handoff} onOpenSource={onShiftSource} />}
    {inboxLinks.length > 0 && <FormyList>
      {inboxLinks.map(source => <li key={source.id}>
        <Link className="platforma-focus-ring inline-flex min-h-9 items-center break-words underline underline-offset-4"
          to={source.inbox_conversation_id ? `/app/conversations/${source.inbox_conversation_id}` : "/app/conversations?unanswered=true"}>
          {source.label}
        </Link>
      </li>)}
    </FormyList>}
    {sources.length > 0 && <details><summary className="platforma-focus-ring cursor-pointer text-xs text-platforma-subtle">{t("aiScenario.sources")}</summary>
      <ul className="mt-2 space-y-1 text-xs">{sources.map(source => {
        const service = /^SERVICE-([1-9]\d*)$/u.exec(source.id)?.[1];
        const label = service && source.label === source.id ? t("nav.services") : formatFormyDatesInText(source.label, timeZone);
        return <li key={source.id}>{service && canOpenService
          ? <Link className="platforma-focus-ring inline-flex min-h-9 items-center break-words underline underline-offset-4"
            to={`${routeMetadata.services.path}?service=${service}`} onClick={onShiftSource}>{label}</Link> : label}</li>;
      })}</ul></details>}
    {recovery.message && <p role={readOnly ? undefined : "alert"} className="text-platforma-danger">{t(recovery.message)}</p>}
    {!readOnly && (pending || processing) && <div className="flex flex-wrap gap-2">
      {pending && <><Button disabled={busy || !canExecute || !turn.actions.some(action => action.status === "suggested")} onClick={() => onAction("confirm")}>
        {turn.actions.length === 1 && turn.actions[0].tool_name === "crm_update" && typeof object(turn.actions[0].input_json.values).notes === "string"
          ? t("voice.list.saveNote") : turn.actions.length === 1 && turn.actions[0].tool_name === "crm_update" && typeof object(turn.actions[0].input_json.values).description === "string"
            ? t("voice.list.saveText") : t("agentChat.confirm")}</Button>
        <Button variant="ghost" disabled={busy} onClick={() => onAction("cancel")}>{t("aiCRM.discard")}</Button></>}
      {processing && <Button variant="ghost" disabled={busy} onClick={() => onAction("cancel")}>{t("agentChat.stop")}</Button>}
    </div>}
    {recoveryActions}
  </div>;
}
