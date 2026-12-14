import { createCrudApi } from "./crud";
import { apiClient, unwrapList } from "./client";
import type { AgentProfile, Bot, BotChannel, BotConversation, BotMessage, IntegrationEventLog } from "../types";

type StarterProfile = { role_description: string; system_prompt: string; rules: string[]; handoff: string[] };
export const botsApi = createCrudApi<Bot, Partial<Bot> & { starter_profile?: StarterProfile }>("/api/bots/");
export const saveAgentConfiguration = async (id: Bot["id"], payload: {
  bot: Pick<Bot, "name" | "default_language" | "settings_json">;
  profile: Partial<AgentProfile>;
}) => {
  const { data } = await apiClient.put<{ bot: Bot; profile: AgentProfile }>(`/api/bots/${id}/configuration/`, payload);
  return data;
};

export const botLifecycleApi = {
  activate: async (id: number | string) => {
    const { data } = await apiClient.post<Bot>(`/api/bots/${id}/activate/`);
    return data;
  },
  pause: async (id: number | string) => {
    const { data } = await apiClient.post<Bot>(`/api/bots/${id}/pause/`);
    return data;
  },
};
export const botChannelsApi = createCrudApi<BotChannel>("/api/bot-channels/");
export const ensureBotChannel = async ({ botId, channel }: { botId: number | string; channel: BotChannel["channel"] }) => {
  const { data } = await apiClient.post<BotChannel>(`/api/bots/${botId}/channels/ensure/`, { channel });
  return data;
};
export const botConversationsApi = createCrudApi<BotConversation>("/api/bot-conversations/");
export const botMessagesApi = createCrudApi<BotMessage>("/api/bot-messages/");

export const integrationEventLogsApi = {
  list: async (params?: { provider?: string; channel?: string; status?: string; direction?: string }) => {
    const { data } = await apiClient.get<IntegrationEventLog[] | { results: IntegrationEventLog[] }>("/api/integration-event-logs/", { params });
    return unwrapList(data);
  },
};

export type BotSuggestedReplyResponse = {
  suggested_reply: string;
  is_mock: boolean;
  model: string;
  tokens_used: number;
  log_id: number;
  messages_used: number;
  provider: string;
  provider_state: "live" | "mock";
  sources: Array<{
    type: "message" | "agent_profile" | "knowledge";
    id: number;
    label: string;
  }>;
};

export const botAiApi = {
  managementSources: async (botId: Bot["id"]) => {
    const { data } = await apiClient.get<AgentManagementSources>(`/api/bots/${botId}/management-sources/`);
    return data;
  },
  preview: async (botId: number, messages: AgentPreviewMessage[], bookingOfferToken?: string, sessionToken?: string) => {
    const { data } = await apiClient.post<AgentPreviewResponse>(`/api/bots/${botId}/preview/`, {
      messages, ...(bookingOfferToken ? { booking_offer_token: bookingOfferToken } : {}),
      ...(sessionToken ? { session_token: sessionToken } : {}),
    }, { timeout: 120_000 });
    return data;
  },
  suggestReply: async (conversationId: number) => {
    const { data } = await apiClient.post<BotSuggestedReplyResponse>(`/api/bot-conversations/${conversationId}/suggest-reply/`);
    return data;
  },
};

export type AgentPreviewMessage = { direction: "inbound" | "outbound"; text: string };
export type AgentManagementGap = { id: number; label: string; branch_id?: number; branch_label?: string };
export type AgentManagementSources = {
  enabled: boolean;
  services: number;
  prices: number;
  specialists: number;
  locations: number;
  addresses: number;
  hours_today: number;
  scheduled_locations?: number;
  branch_scope?: "available" | "unavailable" | "none";
  gap_targets?: Partial<Record<"services" | "locations" | "hours_today", AgentManagementGap[]>>;
  example_services?: { price?: string; booking?: string };
};
export type AgentPreviewResponse = {
  reply: string;
  outcome?: "reply" | "clarification" | "booking_offer" | "booking_intake" | "booking_selection" | "booking_confirmed" | "missing_data" | "handoff" | "paused" | "no_reply" | "ignored";
  session_token?: string;
  memory_enabled?: boolean;
  customer_notice?: string;
  simulated_actions?: string[];
  reason?: string;
  price_source?: { id: number; label: string } | null;
  booking_offer?: { token: string; intro: string; options: string[]; fields: string[] } | null;
  booking_intake_token?: string;
  booking_selected_at?: string;
  handoff_required: boolean;
  decision: string;
  summary: string;
  automatic_reply_enabled: boolean;
  automation_enabled: boolean;
  provider_state: "live" | "mock" | "not_called" | "unavailable";
  sources: Array<{ type: string; id: number; label: string; fact?: string; branch_id?: number }>;
  source_reason?: string;
  log_id: number | null;
  model: string;
  provider: string;
};

export const telegramChannelApi = {
  configure: async ({ channelId, botToken, webhookSecret }: { channelId: number; botToken: string; webhookSecret?: string }) => {
    const { data } = await apiClient.post<{
      ok: boolean;
      token_configured: boolean;
      webhook_secret_configured: boolean;
      status: string;
    }>(`/api/bot-channels/${channelId}/telegram-config/`, {
      bot_token: botToken,
      ...(webhookSecret ? { webhook_secret: webhookSecret } : {}),
    });
    return data;
  },
  setWebhook: async ({ channelId, webhookUrl }: { channelId: number; webhookUrl: string }) => {
    const { data } = await apiClient.post<{ ok: boolean; reason?: string; mock?: boolean; webhook_url?: string }>(
      `/api/bot-channels/${channelId}/set-telegram-webhook/`,
      { webhook_url: webhookUrl },
    );
    return data;
  },
  status: async (channelId: number) => {
    const { data } = await apiClient.get<{
      status: string;
      token_configured: boolean;
      token_verified: boolean;
      bot_username: string;
      webhook_secret_configured: boolean;
      webhook_configured: boolean;
      webhook_url: string;
      webhook_public_ready: boolean;
      inbound_backend_ready: boolean;
      inbound_ready: boolean;
      last_error: string;
      last_inbound_status: string;
      last_inbound_at: string | null;
      last_outbound_status: string;
      last_outbound_at: string | null;
    }>(`/api/bot-channels/${channelId}/telegram-status/`);
    return data;
  },
  testConnection: async (channelId: number) => {
    const { data } = await apiClient.post<{
      ok: boolean;
      reason: string;
      status: string;
      token_configured: boolean;
      bot: Record<string, unknown>;
    }>(`/api/bot-channels/${channelId}/telegram-test-connection/`);
    return data;
  },
  syncUpdates: async (channelId: number) => {
    const { data } = await apiClient.post<{
      ok: boolean;
      processed: number;
      updates_count: number;
      reason?: string;
    }>(`/api/bot-channels/${channelId}/sync-telegram-updates/`);
    return data;
  },
};

export type WhatsAppChannelStatus = {
  coexistence_sync?: { state: string; progress: number; pending_batches: number; error_code: string } | null;
  status: string;
  provider_mode: "mock" | "meta_cloud" | "disabled";
  webhook_url: string;
  phone_number_id_configured: boolean;
  access_token_configured: boolean;
  business_account_id_configured: boolean;
  webhook_secret_configured: boolean;
  verify_token_configured: boolean;
  app_secret_configured: boolean;
  last_error: string;
  last_event_status: string;
  last_event_at: string | null;
};

export const whatsappChannelApi = {
  configure: async ({
    channelId,
    providerMode,
    webhookSecret,
    phoneNumberId,
    accessToken,
    businessAccountId,
    displayPhoneNumber,
  }: {
    channelId: number;
    providerMode: "mock" | "meta_cloud" | "disabled";
    webhookSecret?: string;
    phoneNumberId?: string;
    accessToken?: string;
    businessAccountId?: string;
    displayPhoneNumber?: string;
  }) => {
    const { data } = await apiClient.post<{
      ok: boolean;
      provider_mode: "mock" | "meta_cloud" | "disabled";
      status: string;
      phone_number_id_configured: boolean;
      access_token_configured: boolean;
      webhook_secret_configured: boolean;
    }>(`/api/bot-channels/${channelId}/whatsapp-config/`, {
      provider_mode: providerMode,
      webhook_secret: webhookSecret,
      phone_number_id: phoneNumberId,
      access_token: accessToken,
      business_account_id: businessAccountId,
      display_phone_number: displayPhoneNumber,
    });
    return data;
  },
  testConnection: async (channelId: number) => {
    const { data } = await apiClient.post<{
      ok: boolean;
      mock: boolean;
      reason: string;
      status: string;
      provider_mode: "mock" | "meta_cloud" | "disabled";
      phone_number_id_configured: boolean;
      access_token_configured: boolean;
      phone_number: Record<string, unknown>;
    }>(`/api/bot-channels/${channelId}/whatsapp-test-connection/`);
    return data;
  },
  status: async (channelId: number) => {
    const { data } = await apiClient.get<WhatsAppChannelStatus>(`/api/bot-channels/${channelId}/whatsapp-status/`);
    return data;
  },
};

export type InstagramChannelStatus = {
  status: string;
  provider_mode: "mock" | "meta_graph" | "disabled";
  webhook_url: string;
  instagram_user_id_configured: boolean;
  access_token_configured: boolean;
  page_id_configured: boolean;
  verify_token_configured: boolean;
  app_secret_configured: boolean;
  last_error: string;
  last_event_status: string;
  last_event_at: string | null;
};

export const instagramChannelApi = {
  configure: async ({
    channelId,
    providerMode,
    instagramUserId,
    accessToken,
    pageId,
    username,
  }: {
    channelId: number;
    providerMode: "mock" | "meta_graph" | "disabled";
    instagramUserId?: string;
    accessToken?: string;
    pageId?: string;
    username?: string;
  }) => {
    const { data } = await apiClient.post<{
      ok: boolean;
      provider_mode: "mock" | "meta_graph" | "disabled";
      status: string;
      instagram_user_id_configured: boolean;
      access_token_configured: boolean;
      page_id_configured: boolean;
    }>(`/api/bot-channels/${channelId}/instagram-config/`, {
      provider_mode: providerMode,
      instagram_user_id: instagramUserId,
      access_token: accessToken,
      page_id: pageId,
      username,
    });
    return data;
  },
  testConnection: async (channelId: number) => {
    const { data } = await apiClient.post<{
      ok: boolean;
      mock: boolean;
      reason: string;
      status: string;
      provider_mode: "mock" | "meta_graph" | "disabled";
      instagram_user_id_configured: boolean;
      access_token_configured: boolean;
      instagram_account: Record<string, unknown>;
    }>(`/api/bot-channels/${channelId}/instagram-test-connection/`);
    return data;
  },
  status: async (channelId: number) => {
    const { data } = await apiClient.get<InstagramChannelStatus>(`/api/bot-channels/${channelId}/instagram-status/`);
    return data;
  },
};

export type WebsiteChatConversationPayload = {
  full_name?: string;
  phone?: string;
  email?: string;
  message: string;
  external_user_id?: string;
};

export type WebsiteChatConversationResponse = {
  conversation_id: string;
  message_id: number;
  lead_id: null;
  client_id: null;
  status: string;
};

export const websiteChatApi = {
  channel: async (publicToken: string) => {
    const { data } = await apiClient.get<{
      bot_name: string;
      channel: string;
      status: string;
      default_language: string;
    }>(`/api/public/website-chat/${publicToken}/`);
    return data;
  },
  createConversation: async ({ publicToken, payload }: { publicToken: string; payload: WebsiteChatConversationPayload }) => {
    const { data } = await apiClient.post<WebsiteChatConversationResponse>(
      `/api/public/website-chat/${publicToken}/conversations/`,
      payload,
    );
    return data;
  },
  sendMessage: async ({ publicToken, conversationId, message }: { publicToken: string; conversationId: string; message: string }) => {
    const { data } = await apiClient.post<{ conversation_id: string; message_id: number; status: string }>(
      `/api/public/website-chat/${publicToken}/conversations/${conversationId}/messages/`,
      { message },
    );
    return data;
  },
};
