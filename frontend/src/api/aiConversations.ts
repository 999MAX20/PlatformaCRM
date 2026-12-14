import { apiClient } from "./client";
import type { AIToolCallLog, Id } from "../types";

export type ConversationMode = "work" | "analytics";
export type VoiceCardReference = { entity: "clients" | "tasks" | "appointments" | "leads"; id: number };
export type FormyChoice = { turn: Id; option: number };
export type FormyClarification = { question: string; more?: boolean;
  summary?: { client: string; client_id: number | null; when: string; service?: string; specialist?: string; branch?: string };
  subject?: { entity: "tasks" | "appointments"; id: number; label: string };
  options: { index: number; label: string }[] };
export type TurnStatus = "preparing" | "clarifying" | "awaiting_confirmation" | "executing" | "completed" | "failed" | "cancelled" | "superseded";
export type AgentConversation = {
  id: string; business: Id; agent: Id | null; kind: "staff" | "inbox" | "voice"; title: string; is_archived: boolean;
  revision: number; memory_enabled: boolean; memory_epoch: number; status: TurnStatus | "empty"; updated_at: string;
};
export type VisitReport = {
  from: string; to: string; timezone: string; branch: { id: number; name: string } | null;
  kind?: "interval"; window?: [string, string] | null;
  total: number; counts: Record<"planned" | "completed" | "cancelled" | "no_show", number>;
  visits: { id: number; start_at: string; status: string; service: string }[];
};
export type ShiftHandoffGroup = "cancelled" | "no_show" | "open_tasks" | "awaiting_confirmation";
export type ShiftHandoff = {
  day: string;
  timezone: string;
  sections: Record<ShiftHandoffGroup, {
    count: number;
    items: { id: number; at: string | null; label: string }[];
  } | null>;
};
export type ScheduleEntry = { id: Id; start: string; end: string; service: string; specialist: string; branch: string;
  status: string; patient: { id: Id; name: string } | null };
export type SchedulePage = { changed?: false; date: string; branch: string | null; count: number; rows: ScheduleEntry[];
  offset: number; next_offset: number | null };
export type AgentTurn = {
  id: Id; sequence: number; status: TurnStatus; mode: ConversationMode; message: string; response: string;
  presentation?: "visit_report" | "schedule" | null; visit_report?: VisitReport | null;
  schedule?: SchedulePage | { changed: true } | null;
  speech_language?: "ru" | "kk" | null;
  shift_handoff?: ShiftHandoff | null;
  clarification?: FormyClarification | null;
  callback_workflow?: { day: string; timezone: string; total: number; conversation_id: number | null;
    visits: { id: number; start_at: string; service: string; branch: string }[] } | null;
  redacted: boolean; sources: Array<{ id: string; label: string; inbox_conversation_id?: number }>;
  actions: Array<AIToolCallLog & { fingerprint: string; review?: { timezone: string; values: Record<string, string | null>; before: Record<string, string | null> } }>;
  error_code: string; provider_state: string; completed_steps: number; total_steps: number; created_at: string; updated_at: string;
  completed_at?: string | null;
};
export type ConversationPage = { conversation: AgentConversation; turns: AgentTurn[]; has_more: boolean; next_before: number | null };
const root = "/api/ai/conversations/";
export const aiConversationsApi = {
  async schedulePage(id: string, turn: Id, offset: number) {
    return (await apiClient.get<AgentTurn>(`${root}${id}/`, { params: { schedule_turn: turn, schedule_offset: offset } })).data;
  },
  async listVoice(params: { business: Id; offset?: number }) {
    return (await apiClient.get<{ results: AgentConversation[]; next_offset: number | null }>(root, { params: { ...params, kind: "voice" } })).data;
  },
  async list(params: { business: Id; agent: Id; archived?: boolean; offset?: number }) {
    return (await apiClient.get<{ results: AgentConversation[]; next_offset: number | null }>(root, { params })).data;
  },
  async create(value: { business: Id; agent: Id; mode: ConversationMode; kind?: "staff" } | { business: Id; kind: "voice"; mode?: "work" }) {
    return (await apiClient.post<AgentConversation>(root, value)).data;
  },
  async get(id: string, before?: number, signal?: AbortSignal) {
    return (await apiClient.get<ConversationPage>(`${root}${id}/`, { params: { before }, signal })).data;
  },
  async send(id: string, value: { message: string; idempotency_key: string; mode: ConversationMode; period?: { start: string; end: string }; origin?: "voice"; execution?: "review" | "direct"; current_branch?: number; current_entity?: VoiceCardReference; clarification_choice?: FormyChoice }) {
    return (await apiClient.post<AgentTurn>(`${root}${id}/turns/`, value)).data;
  },
  async speak(id: string, turn: Id, signal: AbortSignal) {
    return (await apiClient.post<Blob>(`${root}${id}/turns/${turn}/speech/`, undefined,
      { signal, responseType: "blob", timeout: 22000 })).data;
  },
  async cancel(id: string, turn: Id) {
    return (await apiClient.post<AgentTurn>(`${root}${id}/turns/${turn}/cancel/`)).data;
  },
  async retry(id: string, turn: Id, idempotency_key: string) {
    return (await apiClient.post<AgentTurn>(`${root}${id}/turns/${turn}/retry/`, { idempotency_key })).data;
  },
  async confirm(id: string, turn: Id, expected_revision: number, actions: Array<{ id: Id; fingerprint: string }>) {
    return (await apiClient.post<AgentTurn>(`${root}${id}/turns/${turn}/confirm/`, { expected_revision, actions })).data;
  },
  async reset(id: string) {
    return (await apiClient.post<AgentConversation>(`${root}${id}/reset-memory/`)).data;
  },
  async archive(id: string, is_archived: boolean) {
    return (await apiClient.patch<AgentConversation>(`${root}${id}/`, { is_archived })).data;
  },
};
