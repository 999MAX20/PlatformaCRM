import { appointmentsApi } from "../../api/appointments";
import { clientsApi } from "../../api/clients";
import { tasksApi } from "../../api/tasks";
import { resolveClientClinicalScope } from "../../api/clientMedicalSummary";
import { routeMetadata } from "../../app/routeMetadata";
import { patientSectionPath } from "../clients/patientSections";
import { dateInTimeZone } from "../../lib/format";
import type { Appointment, Task } from "../../types";
import type { voiceCardContext } from "./context";
import { formyCommand, normalizeFormyName } from "./navigationCommand";
import type { ClinicSetupTopic } from "./learningCatalog";
import type { ClinicalFormyAnswer } from "./formyClinical";
import type { PrevisitSummary } from "../../api/medicalClinical";
import type { AssistantPreparation } from "../../api/medicalAssistants";
import type { DocumentHeadGaps, DocumentHeadQueue } from "../../api/medicalDocuments";
import type { FormyWorkspace } from "./formyOffice";
import type { FormyFollowUpDraft } from "./formyFollowUp";

type Context = ReturnType<typeof voiceCardContext>;
type Message = "denied" | "taskContext" | "noTasks" | "patientContext" | "visitContext" | "patientMissing" | "patientAmbiguous" | "noVisits" | "noUpcoming" | "noToday" | "noCompletedVisit" | "previsitContext";
export type VisitList = { visits: Appointment[]; count: number; heading: "today" | "patientVisits"; patient?: number; own?: boolean };
export type FormyCommandResult =
  | import("./formyListFollowUp").FilteredResult
  | { path: string }
  | { message: Message }
  | { suggestions: true }
  | ClinicalFormyAnswer
  | { previsit: PrevisitSummary }
  | { preparation: AssistantPreparation }
  | { headQueue: DocumentHeadQueue }
  | { headGaps: DocumentHeadGaps }
  | { office: FormyWorkspace }
  | { followUp: FormyFollowUpDraft }
  | { patients: { id: number; name: string; path: string }[] }
  | { tasks: Task[]; count: number; bucket: "today" | "overdue" }
  | VisitList;

type Input = {
  business: number;
  zone: string;
  context?: Context;
  branch?: number;
  internalStock: boolean;
  dental: boolean;
  dentalBooking: boolean;
  medical: boolean;
  medicalWorkspace?: { record_registry: boolean; form_057: boolean };
  userId: number;
  allowed: (resource: "clients" | "appointments" | "tasks" | "analytics" | "leads" | "deals" | "automations",
    action: "view" | "create" | "update") => boolean;
  patientPath: (path: string) => string;
  clinicSetupPath: (topic: ClinicSetupTopic) => string | undefined;
};

export async function runFormyCommand(command: NonNullable<ReturnType<typeof formyCommand>>, input: Input, signal: AbortSignal): Promise<FormyCommandResult> {
  const { business, zone, context, branch, allowed, patientPath } = input;
  const clientId = context?.entity === "clients" ? context.id : undefined;
  const appointmentId = context?.entity === "appointments" ? context.id : undefined;
  const clients = routeMetadata.clients.path;
  const appointments = routeMetadata.appointments.path;
  const clientPath = (id: number) => patientPath(clients + "/" + id);
  const allowedClients = allowed("clients", "view");
  const allowedAppointments = allowed("appointments", "view");
  const denied = { message: "denied" } as const;

  switch (command.kind) {
    case "stockQuality": {
      if (!input.internalStock) return denied;
      const { readFormyWorkspace } = await import("./formyOffice");
      return readFormyWorkspace(command.kind, { business, user: input.userId, branch }, signal);
    }
    case "profitSummary": {
      if (!input.dental || !allowed("analytics", "view")) return denied;
      const { readFormyWorkspace } = await import("./formyOffice");
      return readFormyWorkspace(command.kind, { business, user: input.userId, branch, zone }, signal);
    }
    case "personalKpi":
    case "personalKpiAllocated": {
      if (!input.dental) return denied;
      const { readFormyWorkspace } = await import("./formyOffice");
      return readFormyWorkspace(command.kind, { business, user: input.userId, zone }, signal);
    }
    case "followUpRequest": {
      if (!input.dental || !input.medical || !allowedAppointments) return denied;
      if (!appointmentId) return { message: "visitContext" };
      const { prepareFormyFollowUp } = await import("./formyFollowUp");
      return prepareFormyFollowUp(business, appointmentId, zone, command.nextWeek, signal);
    }
    case "receptionQueue": {
      if (!input.dental || !input.medical) return denied;
      const { openFormyReceptionQueue } = await import("./formyFollowUp");
      return openFormyReceptionQueue(business, branch, signal);
    }
    case "completion":
    case "followUpStatus":
    case "purchaseRequests":
    case "templateQueue":
    case "documentRules":
    case "operationsBrief":
    case "teamWorkload":
    case "financeBrief":
    case "leadsList":
    case "dealsList":
    case "dealsWithoutNextAction":
    case "issuedTasks":
    case "assignedTasks":
    case "supportStatus": {
      const kind = command.kind;
      if (["completion", "followUpStatus", "purchaseRequests", "templateQueue", "documentRules"].includes(kind) && (!input.dental || !input.medical)) return denied;
      if ((kind === "completion" || kind === "followUpStatus") && !allowedAppointments) return denied;
      if ((kind === "operationsBrief" || kind === "teamWorkload" || kind === "financeBrief") && !allowed("analytics", "view")) return denied;
      if ((kind === "leadsList" && !allowed("leads", "view"))
          || ((kind === "dealsList" || kind === "dealsWithoutNextAction") && !allowed("deals", "view"))) return denied;
      if ((kind === "issuedTasks" || kind === "assignedTasks") && !allowed("tasks", "view")) return denied;
      const { readFormyWorkspace } = await import("./formyOffice");
      return readFormyWorkspace(kind, { business, appointment: appointmentId, user: input.userId, branch }, signal);
    }
    case "supportCreate":
      return { path: routeMetadata.support.path + "?new=1" };
    case "automationWorkspace":
      return allowed("automations", "view") ? { path: routeMetadata.automations.path } : denied;
    case "previsit": {
      if (!input.dental || !input.medical || !allowedAppointments) return denied;
      if (!appointmentId) return { message: "previsitContext" };
      const { readFormyPrevisit } = await import("./formyClinical");
      return readFormyPrevisit(business, appointmentId, signal);
    }
    case "assistantPreparation": {
      if (!input.dental || !input.medical) return denied;
      const { readFormyPreparation } = await import("./formyClinical");
      return readFormyPreparation(business, command.period, signal);
    }
    case "headDocumentQueue":
    case "headDocumentGaps": {
      if (!input.dental || !input.medical || !allowedClients || (command.kind === "headDocumentGaps" && !allowedAppointments)) return denied;
      const { readFormyHeadDocuments } = await import("./formyClinical");
      return readFormyHeadDocuments(command.kind, business, signal);
    }
    case "encounter":
    case "encounterHelp":
    case "assistantWorkflow":
    case "form058Help":
    case "form058":
    case "saved058":
    case "form057": {
      if (!input.dental || !input.medical || !input.medicalWorkspace) return denied;
      const { clinicalFormyAnswer } = await import("./formyClinical");
      return clinicalFormyAnswer(command.kind, input, signal, command.kind === "form057" ? command.periodText : undefined);
    }
    case "team":
    case "services":
    case "hours":
    case "shifts": {
      const path = input.clinicSetupPath(command.kind);
      return path ? { path } : denied;
    }
    case "createTask":
    case "createReminder":
      if (!allowed("tasks", "view") || !allowed("tasks", "create")) return denied;
      return { path: routeMetadata.tasks.path + "?create=1" + (command.kind === "createReminder" ? "&focus=reminder" : "") };
    case "editTask":
    case "reassignTask":
    case "completeTask":
    case "cancelTask": {
      if (!allowed("tasks", "view")) return denied;
      if (context?.entity !== "tasks") return { message: "taskContext" };
      const action = { editTask: "edit", reassignTask: "edit", completeTask: "complete", cancelTask: "cancel" }[command.kind];
      const task = await tasksApi.getForBusiness(context.id, business);
      return task.available_actions?.includes(action) ? { path: routeMetadata.tasks.path + "/" + task.id + "?form=" + action } : denied;
    }
    case "todayTasks":
    case "overdueTasks": {
      if (!allowed("tasks", "view")) return denied;
      const bucket = command.kind === "todayTasks" ? "today" : "overdue";
      const result = await tasksApi.listPage({ business, assignee: input.userId, tab: bucket, status: "active", page_size: 10 });
      if (result.results.some(task => task.business !== business || task.assignee !== input.userId)) return denied;
      return result.results.length ? { tasks: result.results, count: result.count, bucket } : { message: "noTasks" };
    }
    case "calendar":
      return allowedAppointments ? { path: routeMetadata.calendar.path } : denied;
    case "patients":
      return allowedClients ? { path: patientPath(clients) } : denied;
    case "createPatient":
      return allowedClients && allowed("clients", "create") ? { path: patientPath(clients) + "?create=1" } : denied;
    case "createVisit":
      if (!allowedAppointments || !allowed("appointments", "create")) return denied;
      if (clientId && allowedClients) {
        const client = await clientsApi.get(clientId);
        if (client.business !== business || client.is_archived) return denied;
        return { path: appointments + "?create=1&client=" + client.id };
      }
      return { path: appointments + "?create=1" };
    case "bookPatient":
    case "patient": {
      const booking = command.kind === "bookPatient";
      if (booking && (!input.dentalBooking || !allowedAppointments || !allowed("appointments", "create"))) return denied;
      if (!allowedClients) return denied;
      const result = await clientsApi.listFiltered({ business, q: command.name, page_size: 50 });
      const name = " " + normalizeFormyName(command.name) + " ";
      const matches = result.clients.filter(client => client.business === business && !client.is_archived
        && (" " + normalizeFormyName(client.full_name) + " ").includes(name));
      if (result.next) return { message: "patientAmbiguous" };
      const path = (id: number) => booking ? appointments + "?" + new URLSearchParams({ create: "1", client: String(id),
        ...(branch ? { branch: String(branch) } : {}) }).toString() : clientPath(id);
      if (matches.length > 1) return { patients: matches.map(client => ({ id: client.id, name: client.full_name, path: path(client.id) })) };
      return matches.length === 1 ? { path: path(matches[0].id) } : { message: "patientMissing" };
    }
    case "medical":
      if (!allowedClients || !input.medical) return denied;
      if (!clientId) return { message: "patientContext" };
      if (!(await resolveClientClinicalScope(business, clientId, signal))) return denied;
      return { path: input.dental ? patientSectionPath(clientPath(clientId), "medical") : clientPath(clientId) + "?tab=clinical" };
    case "openWaitlist":
      return input.dentalBooking && allowedAppointments && allowedClients ? { path: appointments + "/waitlist" } : denied;
    case "lastCompletedVisit": {
      if (!allowedAppointments) return denied;
      const { results } = await appointmentsApi.workspace({
        business, branch, my_practice: "true", workflow: "completed", ordering: "-start_at", page_size: 1,
      });
      const visit = results[0];
      if (visit && (visit.business !== business || (branch && visit.branch !== branch))) return denied;
      return visit ? { path: appointments + "/" + visit.id } : { message: "noCompletedVisit" };
    }
    case "myTodayVisits":
    case "today":
    case "patientVisits":
    case "closestVisit": {
      const isToday = command.kind === "today" || command.kind === "myTodayVisits";
      if (!allowedAppointments || (!isToday && !allowedClients)) return denied;
      if (!isToday && !clientId) return { message: "patientContext" };
      const now = new Date();
      const today = dateInTimeZone(now, zone);
      const nextDay = new Date(today + "T00:00:00Z");
      nextDay.setUTCDate(nextDay.getUTCDate() + 1);
      const closest = command.kind === "closestVisit";
      const params = {
        business, client: isToday ? undefined : clientId, branch: isToday ? branch : undefined,
        my_practice: command.kind === "myTodayVisits" ? "true" : undefined,
        workflow: command.kind === "myTodayVisits" ? "not_cancelled" : closest ? "planned" : undefined,
        start_from: isToday || closest ? today : undefined,
        start_to: isToday ? nextDay.toISOString().slice(0, 10) : undefined,
        ordering: isToday || closest ? "start_at" : "-start_at", page_size: 100,
      };
      if (closest) {
        for (let page = 1; !signal.aborted; page += 1) {
          const result = await appointmentsApi.workspace({ ...params, page });
          if (result.results.some(visit => visit.business !== business || visit.client !== clientId)) return denied;
          const visit = result.results.find(visit => Date.parse(visit.start_at) >= now.getTime());
          if (visit) return { path: appointments + "/" + visit.id };
          if (!result.next) return { message: "noUpcoming" };
        }
        return { message: "noUpcoming" };
      }
      const result = await appointmentsApi.workspace(params);
      if (result.results.some(visit => visit.business !== business || (!isToday && visit.client !== clientId))) return denied;
      if (!result.results.length) return { message: isToday ? "noToday" : "noVisits" };
      return { visits: result.results, count: result.count, heading: isToday ? "today" : "patientVisits",
        patient: isToday ? undefined : clientId, own: command.kind === "myTodayVisits" };
    }
    case "editVisit":
    case "moveVisit":
      if (!allowedAppointments || !allowed("appointments", "update")) return denied;
      if (!appointmentId) return { message: "visitContext" };
      return { path: appointments + "/" + appointmentId + "?form=" + (command.kind === "moveVisit" ? "reschedule" : "edit") };
  }
}
