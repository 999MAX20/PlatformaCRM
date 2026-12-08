import { useState } from "react";
import { useSearchParams } from "react-router";
import { useMutation, useQuery } from "@tanstack/react-query";

import { botChannelsApi } from "../../../api/bots";
import { ycloudApi, ycloudStatusKey } from "../../../api/ycloud";
import { Badge } from "../../../components/ui/Badge";
import { Button } from "../../../components/ui/Button";
import { ToggleSwitch } from "../../../components/ui/Switch";
import { useI18n } from "../../../lib/i18n";
import { cn } from "../../../lib/cn";
import type { Bot as BotType, BotChannel, Id } from "../../../types";
import { InstagramInlineSetup } from "../../integrations/components/setup/InstagramSetup";
import { LogoMark, MessengerSetupDialog } from "../../integrations/components/setup/IntegrationSetupUi";
import { TelegramInlineSetup } from "../../integrations/components/setup/TelegramSetup";
import { WhatsAppInlineSetup } from "../../integrations/components/setup/WhatsAppSetup";
import { ycloudConnectionState } from "../../integrations/channelConnectionState";
import { WebsiteChannelSetup } from "../../integrations/components/setup/WebsiteChannelSetup";
import { channelStatus, channelStatusClass } from "../aiAgentsUtils";
import { FieldHint } from "./AIAgentsShared";
export function ChannelManagerSection(props: {
  businessId: Id;
  bot: BotType;
  canManage: boolean;
  channelByName: (name: BotChannel["channel"]) => BotChannel | undefined;
  addChannel: ReturnType<typeof useMutation<BotChannel, Error, { botId: number; channel: BotChannel["channel"] }>>;
  toggleChannel: ReturnType<typeof useMutation<BotChannel, Error, { channel: BotChannel; status: BotChannel["status"] }>>;
}) {
  const { t } = useI18n();
  const hasAnyChannel = (["website", "telegram", "whatsapp", "instagram"] as const)
    .some((channel) => props.channelByName(channel));
  return (
    <section className="space-y-3">
      <h3 className="text-base font-semibold text-platforma-ink">{t("aiAgents.channelsTitle")}</h3>
      <ChannelsSection {...props} />
      {!hasAnyChannel ? (
        <details className="border-t border-platforma-border pt-2 text-sm text-platforma-subtle">
          <summary className="platforma-focus-ring min-h-11 cursor-pointer py-2 font-semibold">{t("aiAgents.onboarding.channels.helpTitle")}</summary>
          <p className="pb-2 leading-5">{t("aiAgents.onboarding.channels.helpText")}</p>
          <p className="pb-2 leading-5">{t("aiAgents.onboarding.channels.recommendation")}</p>
        </details>
      ) : null}
    </section>
  );
}

function ChannelsSection({
  businessId,
  bot,
  canManage,
  channelByName,
  addChannel,
  toggleChannel,
}: {
  businessId: Id;
  bot: BotType;
  canManage: boolean;
  channelByName: (name: BotChannel["channel"]) => BotChannel | undefined;
  addChannel: ReturnType<typeof useMutation<BotChannel, Error, { botId: number; channel: BotChannel["channel"] }>>;
  toggleChannel: ReturnType<typeof useMutation<BotChannel, Error, { channel: BotChannel; status: BotChannel["status"] }>>;
}) {
  const { t } = useI18n();
  const [searchParams, setSearchParams] = useSearchParams();
  const [selectedChannel, setSetupChannel] = useState<BotChannel["channel"] | null>(null);
  const [createdChannel, setCreatedChannel] = useState<BotChannel | null>(null);
  const [connectingChannel, setConnectingChannel] = useState<BotChannel["channel"] | null>(null);
  const whatsapp = channelByName("whatsapp");
  const ycloudStatus = useQuery({
    queryKey: ycloudStatusKey(whatsapp?.id),
    queryFn: () => ycloudApi.status(whatsapp!.id),
    enabled: canManage && whatsapp?.config_json?.provider_mode === "ycloud",
    refetchInterval: ({ state: { data } }) => data?.available && (data.status === "pending" || data.pending_binding_events) ? 5000 : false,
  });
  const channelCards: Array<{ key: BotChannel["channel"]; title: string; description: string; logo?: string }> = [
    { key: "website", title: t("aiAgents.channel.website"), description: t("aiAgents.channel.websiteText") },
    { key: "telegram", title: "Telegram", description: t("aiAgents.channel.telegramText"), logo: "/integrations_logos/telegram.png" },
    { key: "whatsapp", title: "WhatsApp Business Account", description: t("aiAgents.channel.whatsappText"), logo: "/integrations_logos/whatsapp.png" },
    { key: "instagram", title: "Instagram", description: t("aiAgents.channel.instagramText"), logo: "/integrations_logos/instagram.png" },
  ];
  const requestedChannel = channelCards.find(item => item.key === searchParams.get("channel"))?.key;
  const setupChannel = canManage ? selectedChannel || (requestedChannel && channelByName(requestedChannel) ? requestedChannel : null) : null;
  const activeChannel = setupChannel
    ? channelByName(setupChannel) || (createdChannel?.channel === setupChannel ? createdChannel : undefined)
    : undefined;

  return (
    <>
      <div>
        {channelCards.map((item) => {
          const channel = channelByName(item.key);
          const partner = item.key === "whatsapp" && channel?.config_json?.provider_mode === "ycloud" ? ycloudStatus.data : undefined;
          const state = partner ? ycloudConnectionState(partner) : null;
          const currentStatus = partner?.channel_status ?? channel?.status;
          const connected = currentStatus === "active";
          const unconnectedWhatsApp = item.key === "whatsapp" && channel?.status === "draft" &&
            !channel.external_id && !channel.config_json?.connection_verified;
          const statusChannel = unconnectedWhatsApp ? undefined : channel;
          return (
            <article key={item.key} className="grid grid-cols-1 items-start gap-3 border-b border-platforma-border px-1 py-3 min-[480px]:grid-cols-[minmax(0,1fr)_auto] sm:grid-cols-[minmax(0,1fr)_145px_180px] sm:px-3">
              <div className="flex min-w-0 items-start gap-3">
                <LogoMark compact logo={item.logo} label={item.title} />
                <div className="min-w-0">
                  <h4 className="text-sm font-semibold text-platforma-ink">{item.title}</h4>
                  <details className="mt-1 text-sm leading-5 text-platforma-subtle">
                    <summary className="platforma-focus-ring cursor-pointer py-1">{item.description}</summary>
                    <FieldHint>{t(`aiAgents.hint.channel.${item.key}`)}</FieldHint>
                  </details>
                </div>
              </div>
              {state ? <Badge className="mt-1 w-fit break-words" variant={state.tone === "progress" ? "info" : state.tone}>
                {t(state.key)}
              </Badge> : <span className={cn("mt-1 w-fit max-w-full break-words rounded-full px-2 py-0.5 text-xs font-semibold ring-1",
                channelStatusClass(statusChannel))}>{channelStatus(statusChannel, t)}</span>}
              <div className="flex min-h-10 flex-wrap items-center gap-2 min-[480px]:col-span-2 sm:col-span-1">
                  <Button
                    type="button"
                    className="min-h-11 min-w-[120px] sm:min-h-10"
                    variant={channel ? "secondary" : "primary"}
                    data-focus-return-id={`ai-agent-channel-${bot.id}-${item.key}`}
                    disabled={!canManage || addChannel.isPending}
                    isLoading={addChannel.isPending && connectingChannel === item.key}
                    onClick={() => {
                      if (!channel) {
                        setConnectingChannel(item.key);
                        addChannel.mutate({ botId: Number(bot.id), channel: item.key }, {
                          onSuccess: (created) => {
                            setCreatedChannel(created);
                            setSetupChannel(item.key);
                          },
                          onSettled: () => setConnectingChannel(null),
                        });
                        return;
                      }
                      setCreatedChannel(null);
                      setSetupChannel(item.key);
                    }}
                  >
                    {channel ? t("aiAgents.configure") : t("aiAgents.connect")}
                  </Button>
                  {channel && (item.key === "website" || currentStatus === "active" || currentStatus === "paused") ? (
                    <ToggleSwitch
                      checked={connected}
                      disabled={!canManage}
                      isLoading={toggleChannel.isPending}
                      label={`${item.title}: ${connected ? t("aiAgents.disable") : t("aiAgents.enable")}`}
                      tone="ai"
                      onChange={(checked) => toggleChannel.mutate({ channel, status: checked ? "active" : "paused" }, {
                        onSuccess: () => { if (partner) void ycloudStatus.refetch(); },
                      })}
                    />
                  ) : null}
              </div>
            </article>
          );
        })}
      </div>

      <MessengerSetupDialog
        title={channelCards.find((item) => item.key === setupChannel)?.title || t("aiAgents.connection")}
        logo={channelCards.find((item) => item.key === setupChannel)?.logo}
        open={Boolean(setupChannel)}
        onClose={() => {
          setSetupChannel(null);
          setCreatedChannel(null);
          if (searchParams.has("channel")) {
            setSearchParams(previous => { const next = new URLSearchParams(previous); next.delete("channel"); return next; }, { replace: true });
          }
        }}
        focusReturnId={setupChannel ? `ai-agent-channel-${bot.id}-${setupChannel}` : undefined}
      >
        {setupChannel === "telegram" ? (
          <TelegramInlineSetup canManage={canManage} channel={activeChannel} />
        ) : setupChannel === "whatsapp" ? (
          <WhatsAppInlineSetup businessId={businessId} canManage={canManage} channel={activeChannel} />
        ) : setupChannel === "instagram" ? (
          <InstagramInlineSetup businessId={businessId} canManage={canManage} channel={activeChannel} />
        ) : setupChannel === "website" ? (
          <WebsiteChannelSetup channel={activeChannel} canManage={canManage} pending={toggleChannel.isPending}
            error={toggleChannel.error} onToggle={(channel, status) => toggleChannel.mutate({ channel, status })} />
        ) : null}
      </MessengerSetupDialog>
    </>
  );
}
