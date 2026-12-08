import { createRoot } from "react-dom/client";
import { useState } from "react";
import { QueryClient, QueryClientProvider, useMutation } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { I18nProvider, useI18n } from "../src/lib/i18n";
import { YCloudSetup } from "../src/features/integrations/components/setup/YCloudSetup";
import { WhatsAppInlineSetup } from "../src/features/integrations/components/setup/WhatsAppSetup";
import { NotificationProvider } from "../src/components/notifications/NotificationProvider";
import { ChannelManagerSection } from "../src/features/assistant/components/AIAgentProviderSetupSection";
import { botChannelsApi } from "../src/api/bots";
import type { Bot, BotChannel, BotMessage, FileAttachment } from "../src/types";
import { ProfileMediaSettings } from "../src/features/assistant/components/AIAgentConfigSection";
import type { BotDraftState } from "../src/features/assistant/aiAgentsTypes";
import { MessageBubble } from "../src/features/conversations/components/MessageBubble";
import { ConversationItem } from "../src/features/conversations/components/ConversationItem";
import "../src/lib/focusModality";
import "@fontsource-variable/manrope";
import "@fontsource-variable/noto-sans";
import "../src/styles.css";

const params = new URLSearchParams(location.search);
localStorage.setItem("ai_smb_language", params.get("lang") || "ru");
document.documentElement.lang = params.get("lang") || "ru";
const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
const channel = { id: 42, bot: 9, channel: "whatsapp", status: params.get("paused") ? "paused" : "draft",
  external_id: params.get("paused") ? "existing-phone" : "", config_json: {} } as BotChannel;
function EditorFixture() {
  const addChannel = useMutation<BotChannel, Error, { botId: number; channel: BotChannel["channel"] }>({
    mutationFn: async () => { throw new Error("The fixture already has a WhatsApp channel"); },
  });
  const toggleChannel = useMutation<BotChannel, Error, { channel: BotChannel; status: BotChannel["status"] }>({
    mutationFn: ({ channel: existing, status }) => botChannelsApi.update({ id: existing.id, payload: { status } }),
  });
  const partnerChannel = { ...channel, config_json: { provider_mode: "ycloud" } };
  return <ChannelManagerSection businessId={7} bot={{ id: 9 } as Bot} canManage
    channelByName={name => name === "whatsapp" ? partnerChannel : undefined} addChannel={addChannel} toggleChannel={toggleChannel} />;
}
function MediaFixture() {
  const { t, language } = useI18n();
  const [draft, setDraft] = useState<BotDraftState>({ name: "WhatsApp Media QA", default_language: "ru", settings_json: {} });
  const timestamp = "2026-12-02T07:20:00Z";
  const message = { conversation: 1, direction: "inbound", sender_type: "client", status: "received", text: "", payload_json: {}, created_at: timestamp } as const;
  const original: FileAttachment = { id: 7, business: 7, uploaded_by: null, original_name: "whatsapp-audio.wav", content_type: "audio/wav",
    size: 1000, entity_type: "bot_message", entity_id: "3", visibility: "private", scan_status: "clean", scanned_at: timestamp,
    download_url: "/api/file-attachments/7/download/", created_at: timestamp };
  const samples: BotMessage[] = [
    { ...message, id: 1, inbound_media: { kind: "document", status: "pending" } },
    { ...message, id: 2, inbound_media: { kind: "image", status: "blocked" } },
    { ...message, id: 3, attachments: [original], inbound_media: { kind: "audio", status: "ready", text: "Хочу записаться завтра в 19:00." } },
    { ...message, id: 4, inbound_media: { kind: "document", status: "unsupported" } },
  ];
  return <>
    <ProfileMediaSettings botDraft={draft} setBotDraft={setDraft} canManage={!params.has("readonly")} />
    <div data-testid="media-inbox-fixture" className="mt-6 space-y-2">
      <ConversationItem t={t} active={false} selectable={false} selectedForBulk={false} onToggleSelected={() => undefined}
        onClick={() => undefined} conversation={{ id: 1, business: 7, bot: 9, public_id: "qa", channel: "whatsapp",
          external_user_id: "QA", client: null, lead: null, status: "open", last_message: { ...message, id: 1, media_kind: "document" } }} />
      {samples.map(item => <MessageBubble key={item.id} message={item} t={t} language={language} timeZone="Asia/Qyzylorda" />)}
    </div>
  </>;
}
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={client}><MemoryRouter><I18nProvider><NotificationProvider>
    <main className="mx-auto max-w-3xl p-4">{params.has("media") ? <MediaFixture /> : params.has("editor") ? <EditorFixture /> : params.has("entry")
      ? <WhatsAppInlineSetup channel={channel} businessId={7} canManage={params.get("readonly") !== "1"} />
      : <YCloudSetup channel={channel} canManage={params.get("readonly") !== "1"} />}</main>
  </NotificationProvider></I18nProvider></MemoryRouter></QueryClientProvider>,
);
