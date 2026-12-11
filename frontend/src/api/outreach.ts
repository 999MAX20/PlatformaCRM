import { apiClient, unwrapList } from "./client";
import type { PaginatedResponse } from "./client";
import { createCrudApi } from "./crud";
import type { Id, OutreachCampaign, OutreachConsent, OutreachRecipient, OutreachTemplate } from "../types";

export type OutreachAudiencePreview = {
  count: number;
  clients: Array<{
    id: Id | null;
    full_name: string;
    phone: string;
    telegram_id: string;
    whatsapp_id: string;
    recipient_id: string;
    eligible: boolean;
    suppression_reason: string;
  }>;
  eligible_count: number;
  suppressed_count: number;
};

export type OutreachCampaignStats = {
  campaign_id: Id;
  status: OutreachCampaign["status"];
  total: number;
  sent: number;
  delivered?: number;
  read?: number;
  failed: number;
  skipped: number;
  pending: number;
  delivery_rate: number;
  failure_rate: number;
  suppression_rate: number;
  retryable_failed: number;
  errors: Array<{ code: string; count: number; label: string }>;
};

export type OutreachLaunchChecklist = {
  can_launch: boolean;
  status: OutreachCampaign["status"];
  stats: OutreachCampaignStats;
  checks: Array<{ key: string; label: string; ok: boolean }>;
};

export type AppointmentAutomationStatus = {
  business: Id;
  enabled: boolean;
  total_pending: number;
  total_failed: number;
  failed_notifications: Array<{
    id: Id;
    label: string;
    channel: string;
    client_name: string;
    client_phone: string;
    appointment_id: Id | null;
    send_at: string;
    action_url: string;
  }>;
  scenarios: Array<{
    key: string;
    label: string;
    trigger: string;
    description: string;
    enabled: boolean;
    channel_policy: string;
    counts: {
      pending: number;
      sent: number;
      failed: number;
      cancelled: number;
    };
  }>;
};

export const outreachTemplatesApi = {
  ...createCrudApi<OutreachTemplate>("/api/outreach/templates/"),
};

export type WorkspaceContact = {
  id: number;
  name: string;
  branch: string | null;
  whatsapp_tail: string;
  source?: string;
  reason: "" | "opted_out" | "missing_number" | "duplicate";
};

export type ContactImportStatus = "new" | "existing" | "multiple_matches" | "duplicate_file" | "invalid_number";
export type ContactImportPreview = {
  total: number;
  counts: Partial<Record<ContactImportStatus, number>>;
  rows: Array<{ sheet: string; row: number; name: string; phone_tail: string; status: ContactImportStatus; matches: number }>;
};

type WorkspaceChoice = { id: number; name: string };
export type WorkspaceChoices = {
  branches: WorkspaceChoice[];
  tags: WorkspaceChoice[];
  segments: WorkspaceChoice[];
  templates: Array<WorkspaceChoice & { body: string; language_code: string }>;
};
export type WorkspaceAudience = {
  clients: WorkspaceContact[];
  selected: WorkspaceContact[];
  unavailable_ids: number[];
  audience_revision: string;
  has_more: boolean;
  limit: number;
  channel_ready: boolean;
  template_ready: boolean;
};
export type WorkspaceDraft = {
  name: string;
  message_text: string;
  client_ids: number[];
  template: number | null;
};

export type ServiceCampaign = Omit<OutreachCampaign, "require_opt_in">;

type MessagePreviewInput = Pick<WorkspaceDraft, "client_ids" | "template" | "message_text"> & { recipient: number | null };

type WhatsAppBookContact = {
  id: number;
  name: string;
  whatsapp_tail: string;
  match_count: number;
  client_id: number | null;
  client_name: string;
};

type SenderIssue = "no_sender" | "unsupported_sender" | "no_sender_number" | "delivery_disabled"
  | "missing_sender_credentials" | "expired_sender_credentials" | "unavailable_sender_credentials";
type TemplateIssue = "no_template" | "template_changed" | "unapproved_template" | "template_waiting_for_sender";

export type WorkspaceMessagePreview = {
  sender: { number: string } | null;
  template: { name: string; code: string; language: string; approved: boolean } | null;
  recipient: WorkspaceContact | null;
  message: string | null;
  blockers: Array<SenderIssue | TemplateIssue | "invalid_message" | "missing_name" | "no_recipients" | "unavailable_contacts">;
  readiness: { sender_issue: SenderIssue | null; template_issue: TemplateIssue | null };
  audience_revision: string;
  message_revision: string | null;
};

const campaignEndpoint = "/api/outreach/campaigns/";

export const outreachWorkspaceApi = {
  async list(business: Id, filters: { q: string; status: string; page: number }) {
    const { data } = await apiClient.get<ServiceCampaign[] | PaginatedResponse<ServiceCampaign>>(campaignEndpoint, {
      params: { business, workspace: "service", ...filters },
    });
    return { campaigns: unwrapList(data), count: Array.isArray(data) ? data.length : data.count,
      hasMore: !Array.isArray(data) && Boolean(data.next) };
  },
  async campaign(business: Id, id: Id) {
    return (await apiClient.get<ServiceCampaign>(`${campaignEndpoint}${id}/`, { params: { business, workspace: "service" } })).data;
  },
  async choices(business: Id) {
    return (await apiClient.get<WorkspaceChoices>(`${campaignEndpoint}workspace-choices/`, { params: { business } })).data;
  },
  async audience(business: Id, data: WorkspaceDraftFilters, signal?: AbortSignal) {
    return (await apiClient.post<WorkspaceAudience>(`${campaignEndpoint}workspace-audience/`, data, { params: { business }, signal })).data;
  },
  async whatsappContacts(business: Id, q: string, page: number, signal?: AbortSignal) {
    return (await apiClient.post<{ contacts: WhatsAppBookContact[]; has_more: boolean }>(
      `${campaignEndpoint}workspace-whatsapp-contacts/`, { q, page }, { params: { business }, signal },
    )).data;
  },
  async previewContactImport(business: Id, file: File) {
    const body = new FormData();
    body.append("file", file);
    return (await apiClient.post<ContactImportPreview>(`${campaignEndpoint}workspace-contact-import-preview/`, body, {
      params: { business }, headers: { "Content-Type": "multipart/form-data" },
    })).data;
  },
  async messagePreview(business: Id, data: MessagePreviewInput, signal?: AbortSignal) {
    return (await apiClient.post<WorkspaceMessagePreview>(`${campaignEndpoint}workspace-message-preview/`, data, { params: { business }, signal })).data;
  },
  async save(business: Id, draft: WorkspaceDraft, campaign?: ServiceCampaign) {
    if (campaign) {
      return (await apiClient.patch<ServiceCampaign>(`${campaignEndpoint}${campaign.id}/workspace-draft/`, {
        ...draft, revision: campaign.updated_at,
      })).data;
    }
    return (await apiClient.post<ServiceCampaign>(`${campaignEndpoint}workspace-draft/`, draft, { params: { business } })).data;
  },
  async launch(campaign: ServiceCampaign, reviewed: { ids: number[]; revision: string; messageRevision: string }) {
    return (await apiClient.post<{ notifications: number; replayed: boolean }>(`${campaignEndpoint}${campaign.id}/workspace-launch/`, {
      revision: campaign.updated_at, eligible_ids: reviewed.ids, audience_revision: reviewed.revision, message_revision: reviewed.messageRevision,
    })).data;
  },
};

type WorkspaceDraftFilters = {
  q: string;
  page: number;
  client?: number;
  branch?: number;
  tag?: number;
  segment?: number;
  source?: string;
  last_visit_from?: string;
  last_visit_to?: string;
  last_campaign_from?: string;
  last_campaign_to?: string;
  client_ids: number[];
  template: number | null;
};

export const outreachCampaignsApi = {
  ...createCrudApi<OutreachCampaign>("/api/outreach/campaigns/"),
  previewAudience: async (id: Id) => {
    const { data } = await apiClient.get<OutreachAudiencePreview>(`/api/outreach/campaigns/${id}/preview-audience/`);
    return data;
  },
  prepare: async ({ id, clientIds }: { id: Id; clientIds?: Id[] }) => {
    const { data } = await apiClient.post<{ campaign: OutreachCampaign; created: number; total: number; skipped: number }>(
      `/api/outreach/campaigns/${id}/prepare/`,
      { client_ids: clientIds || [] },
    );
    return data;
  },
  launch: async (id: Id) => {
    const { data } = await apiClient.post<{ campaign: OutreachCampaign; notifications: number; send_at: string }>(`/api/outreach/campaigns/${id}/launch/`);
    return data;
  },
  refreshStatus: async (id: Id) => {
    const { data } = await apiClient.post<{ campaign: OutreachCampaign; counts: Record<string, number> }>(`/api/outreach/campaigns/${id}/refresh-status/`);
    return data;
  },
  stats: async (id: Id) => {
    const { data } = await apiClient.get<OutreachCampaignStats>(`/api/outreach/campaigns/${id}/stats/`);
    return data;
  },
  launchChecklist: async (id: Id) => {
    const { data } = await apiClient.get<OutreachLaunchChecklist>(`/api/outreach/campaigns/${id}/launch-checklist/`);
    return data;
  },
  appointmentAutomationStatus: async (business?: Id) => {
    const { data } = await apiClient.get<AppointmentAutomationStatus>("/api/outreach/campaigns/appointment-automation-status/", {
      params: business ? { business } : undefined,
    });
    return data;
  },
  retryFailed: async ({ id, retryableOnly = false, delayMinutes = 0 }: { id: Id; retryableOnly?: boolean; delayMinutes?: number }) => {
    const { data } = await apiClient.post<{ campaign: OutreachCampaign; queued: number; skipped_non_retryable: number }>(`/api/outreach/campaigns/${id}/retry-failed/`, {
      retryable_only: retryableOnly,
      delay_minutes: delayMinutes,
    });
    return data;
  },
  cancel: async (id: Id) => {
    const { data } = await apiClient.post<OutreachCampaign>(`/api/outreach/campaigns/${id}/cancel/`);
    return data;
  },
};

export const outreachRecipientsApi = {
  ...createCrudApi<OutreachRecipient>("/api/outreach/recipients/"),
  listByCampaign: async (campaignId: Id) => {
    const { data } = await apiClient.get<OutreachRecipient[] | PaginatedResponse<OutreachRecipient>>(`/api/outreach/recipients/?campaign=${campaignId}`);
    return unwrapList(data);
  },
};

export const outreachConsentsApi = {
  ...createCrudApi<OutreachConsent>("/api/outreach/consents/"),
  bulkImport: async (payload: {
    business: Id;
    channel: "telegram" | "whatsapp";
    status: "opted_in" | "opted_out" | "unknown";
    source?: string;
    rows: Array<{ client?: Id; client_id?: Id; phone?: string; email?: string; note?: string }>;
  }) => {
    const { data } = await apiClient.post<{ imported: number; skipped: Array<Record<string, unknown>> }>("/api/outreach/consents/bulk-import/", payload);
    return data;
  },
  bulkImportFile: async (payload: {
    business: Id;
    channel: "telegram" | "whatsapp";
    status: "opted_in" | "opted_out" | "unknown";
    source?: string;
    file: File;
  }) => {
    const formData = new FormData();
    formData.append("business", String(payload.business));
    formData.append("channel", payload.channel);
    formData.append("status", payload.status);
    formData.append("source", payload.source || "file_import");
    formData.append("file", payload.file);
    const { data } = await apiClient.post<{ imported: number; skipped: Array<Record<string, unknown>>; total_rows: number }>("/api/outreach/consents/bulk-import-file/", formData);
    return data;
  },
};
