import { apiClient } from "./client";
import type { Id } from "../types";

export type WorkQueueKey =
  | "pending_results"
  | "overdue_tasks"
  | "stale_leads"
  | "sla_overdue_deals"
  | "no_next_action_deals"
  | "upcoming_appointments"
  | "appointment_confirmations"
  | "unread_conversations"
  | "handoff_conversations"
  | "unread_sla_overdue_conversations"
  | "handoff_sla_overdue_conversations";

export type WorkQueueSummary = Record<WorkQueueKey | "total_attention" | "today_appointments" | "today_confirmations" | "waiting_conversations" | "attention_deals", number>;
export type WorkQueueResource = "tasks" | "leads" | "deals" | "appointments" | "conversations";

export type TaskEscalationLevel = "none" | "watch" | "escalate" | "critical" | string;

export type WorkQueueBaseItem = {
  type: "task" | "lead" | "deal" | "appointment" | "conversation";
  id: Id;
  title: string;
  href: string;
};

export type WorkQueueTaskItem = WorkQueueBaseItem & {
  type: "task";
  priority: string;
  due_at: string | null;
  client_id: Id | null;
  lead_id: Id | null;
  deal_id: Id | null;
  appointment_id: Id | null;
  conversation_id: Id | null;
  assignee_id: Id | null;
  overdue_minutes: number;
  escalation_level: TaskEscalationLevel;
  escalation_reason: string;
};

export type WorkQueueLeadItem = WorkQueueBaseItem & {
  type: "lead";
  status: string;
  source: string;
  client_id: Id | null;
  responsible_user_id: Id | null;
  age_hours: number | null;
};

export type WorkQueueDealItem = WorkQueueBaseItem & {
  type: "deal";
  reason: "sla_overdue" | "no_next_action" | string;
  status: string;
  stage_id: Id | null;
  stage_name: string;
  client_id: Id | null;
  owner_id: Id | null;
  amount: string | null;
  currency: string;
  risk_level: "low" | "medium" | "high" | string;
  risk_percent: number;
};

export type WorkQueueAppointmentItem = WorkQueueBaseItem & {
  type: "appointment";
  status: string;
  client_id: Id | null;
  lead_id: Id | null;
  service_id: Id;
  resource_id: Id | null;
  resource_name: string;
  start_at: string;
  end_at: string;
};

export type WorkQueueConversationItem = WorkQueueBaseItem & {
  type: "conversation";
  reason: "unread" | "handoff_required" | string;
  channel: string;
  priority: string;
  unread_count: number;
  handoff_required: boolean;
  handoff_reason: string;
  client_id: Id | null;
  lead_id: Id | null;
  deal_id: Id | null;
  assigned_to_id: Id | null;
  last_message_at: string | null;
  last_inbound_at: string | null;
  sla_minutes: number;
  sla_due_at: string | null;
  sla_overdue_minutes: number;
};

export type WorkQueueItem =
  | WorkQueueTaskItem
  | WorkQueueLeadItem
  | WorkQueueDealItem
  | WorkQueueAppointmentItem
  | WorkQueueConversationItem;

export type WorkQueuesResponse = {
  business: Id;
  generated_at: string;
  limit: number;
  day: string;
  timezone: string;
  available: Record<WorkQueueResource, boolean>;
  scope: Record<WorkQueueResource, "own" | "team" | "business" | "none" | null>;
  attention: Array<WorkQueueItem & { attention_reason: string; attention_at: string | null }>;
  summary: WorkQueueSummary;
  queues: {
    pending_results?: WorkQueueAppointmentItem[];
    overdue_tasks: WorkQueueTaskItem[];
    stale_leads: WorkQueueLeadItem[];
    sla_overdue_deals: WorkQueueDealItem[];
    no_next_action_deals: WorkQueueDealItem[];
    upcoming_appointments: WorkQueueAppointmentItem[];
    appointment_confirmations: WorkQueueAppointmentItem[];
    unread_conversations: WorkQueueConversationItem[];
    handoff_conversations: WorkQueueConversationItem[];
    unread_sla_overdue_conversations: WorkQueueConversationItem[];
    handoff_sla_overdue_conversations: WorkQueueConversationItem[];
  };
};

export const workQueuesApi = {
  get: async (params: { business: Id; limit?: number; workflow?: "appointments" | "legacy" }, signal?: AbortSignal) => {
    const { data } = await apiClient.get<WorkQueuesResponse>("/api/work-queues/", { params, signal });
    return data;
  },
};
