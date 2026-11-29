import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider, useMutation } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { I18nProvider } from "../src/lib/i18n";
import { YCloudSetup } from "../src/features/integrations/components/setup/YCloudSetup";
import { WhatsAppInlineSetup } from "../src/features/integrations/components/setup/WhatsAppSetup";
import { NotificationProvider } from "../src/components/notifications/NotificationProvider";
import { ChannelManagerSection } from "../src/features/assistant/components/AIAgentProviderSetupSection";
import { botChannelsApi } from "../src/api/bots";
import type { Bot, BotChannel } from "../src/types";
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
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={client}><MemoryRouter><I18nProvider><NotificationProvider>
    <main className="mx-auto max-w-3xl p-4">{params.has("editor") ? <EditorFixture /> : params.has("entry")
      ? <WhatsAppInlineSetup channel={channel} businessId={7} canManage={params.get("readonly") !== "1"} />
      : <YCloudSetup channel={channel} canManage={params.get("readonly") !== "1"} />}</main>
  </NotificationProvider></I18nProvider></MemoryRouter></QueryClientProvider>,
);
