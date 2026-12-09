import { analyticsApi } from "../../api/analytics";
import { normalizeAppError } from "../../api/appError";
import { dealsApi } from "../../api/deals";
import { leadsApi } from "../../api/leads";
import { medicalClinicalApi } from "../../api/medicalClinical";
import { medicalDocumentRulesApi } from "../../api/medicalDocumentRules";
import { medicalReceptionApi } from "../../api/medicalReception";
import { medicalTemplatesApi } from "../../api/medicalTemplates";
import { personalKpiApi } from "../../api/personalKpi";
import type { KpiBasis } from "../../api/kpiPreview";
import { profitLossApi, type ProfitLossPeriod } from "../../api/profitLoss";
import { procurementApi } from "../../api/procurement";
import { defaultExpiryWindow, stockApi, stockExpiryPath } from "../../api/stock";
import { supportApi } from "../../api/support";
import { tasksApi } from "../../api/tasks";
import { workQueuesApi } from "../../api/workQueues";
import { routeMetadata } from "../../app/routeMetadata";
import { dateInTimeZone } from "../../lib/format";
import type { FinancialReport } from "../../types";

export type WorkspaceKind = "completion" | "followUpStatus" | "templateQueue" | "documentRules" |
  "operationsBrief" | "teamWorkload" | "financeBrief" | "supportStatus" | "leadsList" | "dealsList" |
  "dealsWithoutNextAction" | "issuedTasks" | "assignedTasks" | "purchaseRequests" | "personalKpi" | "personalKpiAllocated" |
  "profitSummary" | "stockQuality";

type WorkspaceMetric = { label: string; value: number };

export type FormyWorkspace = {
  kind: WorkspaceKind;
  path: string;
  rows: { id: number | string; name?: string; label?: string; detail?: string; revision?: number; href?: string;
    note?: string; at?: string | null; stats?: WorkspaceMetric[] }[];
  partial?: boolean;
  state?: string;
  period?: { start: string; end: string };
  stats?: WorkspaceMetric[];
  finance?: FinancialReport;
  kpi?: { basis: KpiBasis; amount: string | null };
  profit?: Pick<ProfitLossPeriod["lines"], "operating_result" | "net_result" | "recognized_net" | "material_costs">;
  branchName?: string;
};

export async function readFormyWorkspace(kind: WorkspaceKind, { business, appointment, user, branch, zone = "UTC" }: {
  business: number; appointment?: number; user: number; branch?: number; zone?: string;
},
  signal: AbortSignal): Promise<{ office: FormyWorkspace } | { message: "denied" | "visitContext" }> {
  const denied = { message: "denied" } as const;
  try {
    switch (kind) {
      case "stockQuality": {
        const context = await stockApi.context(business, signal);
        const source = branch === undefined ? context.branches[0] : context.branches.find(item => item.id === branch);
        if (!source) {
          if (branch !== undefined) return denied;
          return { office: { kind, path: stockExpiryPath(), rows: [], state: "stock.noBranch" } };
        }
        if (context.external_authority) {
          return { office: { kind, path: stockExpiryPath(source.id), rows: [], branchName: source.name, state: "stock.erpReadOnly" } };
        }
        const { quality } = await stockApi.expiry(business, source.id, defaultExpiryWindow, "", "", "", 0, signal);
        const stats = Object.entries(quality.fields).flatMap(([field, counts]) => counts.applicable > counts.known
          ? [{ label: `stock.expiry.quality.${field}`, value: counts.applicable - counts.known }] : []);
        return { office: { kind, path: stockExpiryPath(source.id), rows: [], branchName: source.name, stats,
          state: !quality.applicable ? "stock.expiry.quality.empty" : stats.length
            ? "voice.office.stockQualityGaps" : "voice.office.stockQualityComplete" } };
      }
      case "profitSummary": {
        const end = dateInTimeZone(new Date(), zone);
        const start = `${end.slice(0, 7)}-01`;
        const branchId = branch === undefined ? undefined : String(branch);
        const report = await profitLossApi.report(business, { start, end, branch: branchId, compare: false }, signal);
        const period = report.current;
        if (period.start !== start || period.end !== end || report.currency !== "KZT" ||
            String(report.branch ?? "") !== (branchId ?? "")) return denied;
        const params = new URLSearchParams({ start, end });
        if (branchId) params.set("branch", branchId);
        const branchName = report.branches.find(item => String(item.id) === branchId)?.name;
        const { operating_result, net_result, recognized_net, material_costs } = period.lines;
        return { office: { kind, path: `/app/finance/profit-loss?${params}`, period: { start, end }, rows: [], branchName,
          profit: { operating_result, net_result, recognized_net, material_costs },
          state: operating_result.state === "unknown" || net_result.state === "unknown" ? "voice.office.profitIncomplete" : undefined } };
      }
      case "personalKpi":
      case "personalKpiAllocated": {
        const end = dateInTimeZone(new Date(), zone);
        const start = `${end.slice(0, 7)}-01`;
        const basis = kind === "personalKpi" ? "rendered" : "allocated";
        const report = await personalKpiApi.report(business, { start, end, basis }, signal);
        if (report.start !== start || report.end !== end || report.basis !== basis) return denied;
        const params = new URLSearchParams({ start, end, basis });
        const source: FormyWorkspace = { kind, path: `/app/kpi/me?${params}`, period: { start, end }, rows: [] };
        if (report.state !== "ready") return { office: { ...source,
          state: report.state === "setup_required" ? "personalKpi.setup" : "voice.office.personalKpiLimited" } };
        return { office: { ...source, kpi: { basis, amount: report.basis_total },
          stats: [{ label: "voice.office.kpiConfirmed", value: report.confirmed_count }, {
            label: "voice.office.kpiReview", value: report.review_count,
          }],
          state: report.basis_total === null ? "personalKpi.empty" : undefined } };
      }
      case "issuedTasks":
      case "assignedTasks": {
        const created = kind === "issuedTasks";
        const tab = created ? "created" : "my";
        const page = await tasksApi.listPage({ business, tab, page_size: 10 }, signal);
        if (page.results.some(row => Number(row.business) !== business ||
            Number(created ? row.created_by : row.assignee) !== Number(user))) return denied;
        return { office: { kind, path: `${routeMetadata.tasks.path}?tab=${tab}`, partial: page.count > page.results.length,
          rows: page.results.map(row => ({ id: row.id, name: row.title, detail: `taskWorkspace.status.${row.status}`,
            href: `${routeMetadata.tasks.path}/${row.id}`, note: row.assignee_name, at: row.due_at })) } };
      }
      case "purchaseRequests": {
        const context = await procurementApi.context(business, signal);
        const branches = context.branches.filter(item => !branch || item.id === branch);
        if (branch && !branches.length) return denied;
        const results = await Promise.all(branches.slice(0, 4).map(async item => ({
          branch: item, page: await procurementApi.list({ business_id: business, branch_id: item.id }, 0, signal),
        })));
        if (results.some(item => item.page.results.some(row => row.branch_id !== item.branch.id))) return denied;
        const rows = results.flatMap(item => item.page.results.map(row => ({ id: row.id, name: row.material,
          note: item.branch.name, detail: `procurement.state.${row.state}` })));
        return { office: { kind, path: routeMetadata.dashboard.path, rows: rows.slice(0, 12),
          partial: rows.length > 12 || branches.length > 4 || results.some(item => item.page.next_id !== null) } };
      }
      case "dealsWithoutNextAction": {
        const queue = await workQueuesApi.get({ business, limit: 8, workflow: "legacy" }, signal);
        if (Number(queue.business) !== business || !queue.available.deals) return denied;
        const rows = queue.queues.no_next_action_deals;
        const total = queue.summary.no_next_action_deals;
        return { office: { kind, path: routeMetadata.deals.path, partial: total > rows.length,
          stats: [{ label: "voice.office.dealsWithoutNextAction", value: total }],
          rows: rows.map(row => ({ id: row.id, name: row.title, href: `${routeMetadata.deals.path}/${row.id}`, note: row.stage_name })) } };
      }
      case "leadsList":
      case "dealsList": {
        const deals = kind === "dealsList";
        const path = deals ? routeMetadata.deals.path : routeMetadata.leads.path;
        const params = { business, page: 1, page_size: 10 };
        const page = deals ? await dealsApi.listPaginated({ ...params, status: "open" }, signal)
          : await leadsApi.listPaginated(params, signal);
        if (page.results.some(row => Number(row.business) !== business)) return denied;
        return { office: { kind, path, partial: !!page.next, rows: page.results.map(row => ({
          id: row.id, name: "title" in row ? row.title : `#${row.id}`, href: `${path}/${row.id}`,
        })) } };
      }
      case "templateQueue": {
        const page = await medicalTemplatesApi.pending(business, undefined, signal);
        return { office: { kind, path: "/app/settings?templates=reviews#medical-templates", partial: page.next_before_id !== null,
          rows: page.results.map(row => ({ id: row.version_id, name: row.title, revision: row.revision })) } };
      }
      case "documentRules": {
        const page = await medicalDocumentRulesApi.list(business, "", undefined, signal);
        return { office: { kind, path: "/app/settings?templates=rules#medical-templates", partial: page.next_before_id !== null,
          rows: page.results.map(row => ({ id: row.version_id, name: row.content.name, revision: row.revision })) } };
      }
      case "completion": {
        if (!appointment) return { message: "visitContext" };
        const context = await medicalClinicalApi.appointmentContext({ business_id: business, appointment_id: appointment }, signal);
        if (context.business_id !== business || context.appointment.id !== appointment) return denied;
        const path = `${routeMetadata.appointments.path}/${appointment}`;
        if (!context.encounter) return { office: { kind, path, rows: [], state: "voice.office.visitNotStarted" } };
        if (context.encounter.state === "finalized") return { office: { kind, path, rows: [], state: "voice.office.visitFinalized" } };
        const result = await medicalClinicalApi.completion(context.encounter.id, { business_id: business, patient_id: context.patient.id }, signal);
        return { office: { kind, path, state: result.ready ? result.early ? "voice.office.visitEarly" : "voice.office.visitReady" : "voice.office.visitBlocked",
          rows: [
            ...result.missing_fields.map(field => ({ id: field, label: `medical.clinical.${field}` })),
            ...result.documents.filter(item => !item.ready).map(item => ({ id: item.kind_id, name: item.name,
              detail: item.version_id === null ? "medical.formy.headGapsStatus.missing" : "medical.formy.headGapsStatus.unfinished" })),
          ] } };
      }
      case "followUpStatus": {
        if (!appointment) return { message: "visitContext" };
        const scope = await medicalReceptionApi.completedScope({ business_id: business, appointment_id: appointment }, signal);
        const page = await medicalReceptionApi.primary({ business_id: business, patient_id: scope.patient_id,
          encounter_id: scope.encounter_id, participation_id: scope.participation_id, limit: 8 }, signal);
        if (page.results.some(row => row.source_appointment_id !== appointment)) return denied;
        return { office: { kind, path: `${routeMetadata.appointments.path}/${appointment}`, partial: page.next_offset !== null,
          rows: page.results.map(row => ({ id: row.id, name: row.service_name, detail: `medical.reception.state.${row.state}`,
            note: row.assignee_name ?? undefined, at: row.appointment_start_at,
            href: row.booked_appointment_id && row.appointment_start_at ?
              `${routeMetadata.appointments.path}/${row.booked_appointment_id}` : undefined })) } };
      }
      case "supportStatus": {
        const page = await supportApi.list({ platform: false, business }, { page: 1, page_size: 10, status: "active" }, signal);
        return { office: { kind, path: routeMetadata.support.path, partial: !!page.next,
          rows: page.results.map(row => ({ id: row.id, name: row.number, detail: `supportCases.status.${row.status}`,
            href: `${routeMetadata.support.path}/${row.id}` })) } };
      }
      case "teamWorkload":
      case "financeBrief":
      case "operationsBrief": {
        const report = await analyticsApi.workspace(business, {}, { signal, compare: false });
        if (Number(report.business) !== business) return denied;
        const { start, end } = report.period;
        if (kind === "teamWorkload") {
          if (!report.team.available) return denied;
          const params = new URLSearchParams({ start, end, tab: "team" });
          return { office: { kind, path: `${routeMetadata.analytics.path}?${params}`, period: { start, end },
            state: `analyticsWorkspace.scope.${report.team.scope}`, partial: report.team.rows.length > 8,
            rows: report.team.rows.slice(0, 8).map(row => ({ id: row.id, name: row.name, stats: [
              { label: "appointments.title", value: row.appointments },
              { label: "records.completed", value: row.completed_appointments },
              { label: "dashboard.openTasks", value: row.open_tasks },
              { label: "analytics.overdueTasks", value: row.overdue_tasks },
              { label: "analytics.unansweredConversations", value: row.unanswered },
            ].flatMap(({ label, value }) => value === null ? [] : [{ label, value }]) })) } };
        }
        const finance = kind === "financeBrief";
        const params = new URLSearchParams({ start, end, tab: finance ? "finance" : "overview" });
        const metrics = [
          { label: "voice.office.visits", value: report.appointments.total },
          { label: "voice.office.completedVisits", value: report.appointments.completed },
          { label: "voice.office.repeatClients", value: report.appointments.repeat_clients },
          { label: "voice.office.overdueTasks", value: report.current.overdue_tasks },
        ];
        return { office: { kind, path: `${routeMetadata.analytics.path}?${params}`, period: { start, end }, rows: [],
          ...(finance ? { finance: report.financial } : {
            stats: metrics.flatMap(({ label, value }) => value == null ? [] : [{ label, value }]),
          }),
        } };
      }
    }
  } catch (error) {
    if ([403, 404].includes(normalizeAppError(error).status ?? 0)) return denied;
    throw error;
  }
}
