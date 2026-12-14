import { ArrowUpRight } from "lucide-react";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { cn } from "../../../lib/cn";
import { botLifecycleApi } from "../../../api/bots";
import { Button } from "../../../components/ui/Button";
import { Modal } from "../../../components/ui/Modal";
import { ErrorState } from "../../../components/ui/StateViews";
import { LogoMark } from "../../integrations/components/setup/IntegrationSetupUi";
import { providerCatalog } from "../../integrations/config/providerCatalog";
import { Link } from "react-router";
import { useI18n } from "../../../lib/i18n";
import type { Bot, BotChannel } from "../../../types";
import type { AgentSection, OnboardingStep } from "../aiAgentsTypes";
import { OnboardingProgress } from "./AIAgentsShared";
import { AIAgentPreview } from "./AIAgentPreview";
import { CustomerAgentActivity } from "./CustomerAgentActivity";
import { channelStatus, channelStatusClass } from "../aiAgentsUtils";
import { customerActionsFromSettings } from "../customerActions";

export function TestAndLaunchSection({ bot, dirty, canTest, fillHeight = false }: {
  bot: Bot; dirty: boolean; canTest: boolean; fillHeight?: boolean;
}) {
  return <AIAgentPreview key={bot.id} botId={bot.id} version={bot.updated_at} businessId={bot.business}
    blocked={dirty || !bot.readiness?.profile_ready} canTest={canTest} fillHeight={fillHeight} />;
}

export function CustomerAgentOverview({ bot, onboardingSteps, channels, canViewChannels, canManageChannels, canManage, dirty, bookingAllowed, onNavigateSection }: {
  bot: Bot; onboardingSteps: OnboardingStep[]; channels: BotChannel[]; canViewChannels: boolean; canManageChannels: boolean;
  canManage: boolean; dirty: boolean; bookingAllowed: boolean;
  onNavigateSection: (section: AgentSection) => void;
}) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const statusMutation = useMutation({
    mutationFn: (transition: "activate" | "pause") => botLifecycleApi[transition](bot.id),
    onSuccess: (changedBot) => {
      queryClient.setQueryData<Bot[]>(["bots"], bots => bots?.map(item => item.id === changedBot.id ? changedBot : item));
      setConfirmOpen(false);
    },
    onSettled: () => Promise.all([
      queryClient.invalidateQueries({ queryKey: ["bots"] }),
      queryClient.invalidateQueries({ queryKey: ["ai-runtime-agents"] }),
    ]),
  });
  const readiness = bot.readiness;
  const active = bot.status === "active";
  const ready = Boolean(readiness?.is_ready);
  const actions = customerActionsFromSettings(bot.settings_json);
  const legacyMode = readiness?.legacy_channel_actions
    && (bot.settings_json.auto_crm_pipeline as Record<string, unknown> | undefined)?.mode !== "customer_actions";
  const mode = legacyMode ? "channel" : !actions.enabled ? "off" : actions.auto_send_reply ? "automatic" : "staff";
  const booking = readiness?.booking;
  const bookingState = booking?.enabled ? booking.setup_ready && !readiness?.clinic_missing?.length ? "automatic" : "incomplete"
    : actions.enabled && actions.create_appointment && bookingAllowed && actions.appointment_creation_policy === "staff_confirmation" ? "staff"
    : bot.settings_json.view_availability === true && readiness?.capabilities?.offer_slots ? "view" : "off";
  const activeChannelNames = [...new Set(channels.filter(channel => channel.status === "active").map(channel =>
    t(channel.channel === "whatsapp" ? "aiAgents.overview.whatsapp" : `channel.${channel.channel}`)))].join(", ");
  const launchState = active ? ready ? "active" : "activeBlocked" : ready ? "ready" : "blocked";
  const launchHint = dirty && !active ? t("aiAgents.readiness.savedConfiguration") : t(`aiAgents.overview.hint.${launchState}`);
  let next: { code: string; section?: AgentSection } | undefined;
  if (dirty) next = { code: "save" };
  else if (readiness && !readiness.profile_ready) next = { code: "profile", section: "profile" };
  else if (readiness && !readiness.channel_ready) next = { code: "channel", section: canViewChannels ? "channels" : undefined };
  else if (readiness?.clinic_missing?.length) next = { code: "clinic", section: "knowledge" };
  else if (readiness?.missing.includes("booking")) next = { code: "booking", section: "actions" };
  else if (readiness && !readiness.knowledge_ready) next = { code: "knowledge", section: "knowledge" };
  else if (readiness?.provider && !readiness.provider.configuration_ready) next = { code: "provider", section: "advanced" };
  else if (mode === "off") next = { code: "replies", section: "actions" };
  const nextSection = next?.section;
  return <div className="mx-auto w-full max-w-[880px] space-y-6" data-testid="agent-overview">
    <section className="space-y-4">
      <h3 className="text-lg font-semibold text-platforma-ink">{t("aiAgents.launchControlTitle")}</h3>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
        {canViewChannels && <p className="font-medium text-platforma-ink">{activeChannelNames || t("aiAgents.status.notConnected")}</p>}
        <p className="text-platforma-subtle">{t("aiAgents.overview.replyMode")} <Link className="platforma-focus-ring ml-1 font-semibold text-brand-800 underline" to={`/app/ai-agents/${bot.id}/actions`}>{t(`aiAgents.actions.replyMode.${mode}`)}</Link></p>
      </div>
      <OnboardingProgress steps={onboardingSteps} canViewChannels={canViewChannels} />
      {Boolean(readiness?.clinic_missing?.length) && <div className="space-y-1 text-sm" data-testid="agent-clinic-gaps">
        <p className="font-semibold">{t(active ? "aiAgents.clinic.restricted" : "aiAgents.readiness.missing.clinic")}</p>
        <ul className="list-disc pl-5">{readiness?.clinic_missing?.map(key =>
          <li key={key}>{t(`aiAgents.clinic.${key}`)}</li>)}</ul>
        <Link className="platforma-focus-ring inline-flex min-h-11 items-center text-brand-800 underline"
          to={`/app/ai-agents/${bot.id}/knowledge`}>{t("aiAgents.managementSources.title")}</Link>
      </div>}
      {readiness?.provider && (!readiness.provider.configuration_ready || readiness.provider.state === "mock") && <p className="text-sm text-platforma-subtle" role="status">
        {t(`aiAgents.readiness.provider.${readiness.provider.state}`)}
      </p>}
      <div className="space-y-2 border-b border-platforma-border pb-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm font-semibold">
            {t("aiAgents.overview.booking")} <span className="font-normal text-platforma-subtle">{t(`aiAgents.overview.booking.${bookingState}`)}</span>
          </p>
          <Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm text-brand-800 underline" to={`/app/ai-agents/${bot.id}/actions`}>
            {t("aiAgents.overview.bookingLink")}
          </Link>
        </div>
        {booking?.missing.map(reason => <p key={reason} className="text-sm text-platforma-subtle">{t(`aiAgents.readiness.booking.${reason}`)}</p>)}
        {((bookingState === "off" || bookingState === "incomplete") && !readiness?.missing.includes("booking")) && <p className="text-sm text-platforma-subtle">{t("aiAgents.overview.bookingOnly")}</p>}
      </div>
      <div className={cn("space-y-3 rounded-xl p-4", ready ? "bg-brand-50" : "bg-surface-muted")}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p role="status" className="font-semibold text-platforma-ink">{t(launchState === "ready" && mode === "automatic"
              ? "aiAgents.overview.state.readyReplies" : `aiAgents.overview.state.${launchState}`)}</p>
            {next ? <p className="mt-1 text-sm text-platforma-subtle" data-testid="agent-next-step">{t(`aiAgents.overview.next.${next.code}`)}</p>
              : <p className="mt-1 text-sm text-platforma-subtle">{launchHint}</p>}
          </div>
          {canManage && <Button type="button" variant={active ? "secondary" : "primary"} data-focus-return-id="agent-launch"
            disabled={!active && (!ready || dirty)} isLoading={statusMutation.isPending} onClick={() => {
              statusMutation.reset();
              if (active) statusMutation.mutate("pause");
              else setConfirmOpen(true);
            }}>{t(active ? "aiAgents.pauseAgent" : "aiAgents.activateAgent")}</Button>}
        </div>
        {canManage && next && nextSection && <Button variant="secondary" type="button" onClick={() => onNavigateSection(nextSection)}>
          {t(`aiAgents.overview.nextAction.${next.code}`)}
        </Button>}
        {!confirmOpen && statusMutation.error ? <ErrorState inFlow error={statusMutation.error} /> : null}
      </div>
      <Modal title={t("aiAgents.overview.confirmTitle")} open={confirmOpen} focusReturnId="agent-launch"
        onClose={() => { if (!statusMutation.isPending) setConfirmOpen(false); }}>
        <p className="text-sm text-platforma-subtle">{t("aiAgents.overview.confirmText", { mode: t(`aiAgents.actions.replyMode.${mode}`) })}</p>
        {statusMutation.error ? <div className="mt-3"><ErrorState inFlow error={statusMutation.error} /></div> : null}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" disabled={statusMutation.isPending} onClick={() => setConfirmOpen(false)}>{t("common.cancel")}</Button>
          <Button type="button" disabled={!canManage || !ready || dirty} isLoading={statusMutation.isPending} onClick={() => statusMutation.mutate("activate")}>
            {t("aiAgents.activateAgent")}
          </Button>
        </div>
      </Modal>
    </section>
    <CustomerAgentActivity bot={bot} />
    {canViewChannels && <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-base font-semibold">{t("aiAgents.channelsTitle")}</h3>
        <Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm font-semibold text-brand-800 underline" to={`/app/ai-agents/${bot.id}/channels`}>{t("aiAgents.configure")}</Link>
      </div>
      {channels.length ? <div className="grid max-w-[732px] gap-3 sm:grid-cols-2">{channels.map(channel => {
        const title = t(`channel.${channel.channel}`);
        const actionKey = channel.status === "draft" ? "aiAgents.channel.finishSetup" : channel.status === "error" ? "aiAgents.channel.checkConnection" : "aiAgents.channel.openSettings";
        return <article key={channel.id} className="w-full min-w-0 max-w-[360px] rounded-xl border border-platforma-border bg-white p-4">
          <div className="flex flex-wrap items-start gap-3">
            <LogoMark compact logo={providerCatalog.find(provider => provider.provider === channel.channel)?.logo} label={title} />
            <div className="min-w-0">
              <h4 className="break-words text-sm font-semibold text-platforma-ink">{title}</h4>
              <span className={cn("mt-2 inline-block max-w-full break-words rounded-md px-2 py-1 text-xs font-semibold ring-1", channelStatusClass(channel))}>{channelStatus(channel, t)}</span>
            </div>
          </div>
          <Link className="platforma-focus-ring mt-3 inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-brand-800 underline sm:min-h-9"
            to={`/app/ai-agents/${bot.id}/channels${canManageChannels ? `?channel=${channel.channel}` : ""}`}>
            {t(canManageChannels ? actionKey : "aiAgents.channel.openSettings")}<ArrowUpRight aria-hidden="true" size={16} className="shrink-0" />
          </Link>
        </article>;
      })}</div> : <p className="text-sm text-platforma-subtle">{t("aiAgents.status.notConnected")}</p>}
    </section>}
  </div>;
}
