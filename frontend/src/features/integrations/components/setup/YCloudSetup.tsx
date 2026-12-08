import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";

import { ycloudApi, ycloudStatusKey, type YCloudOnboardingType, type YCloudStatus } from "../../../../api/ycloud";
import { botChannelsApi } from "../../../../api/bots";
import { Button } from "../../../../components/ui/Button";
import { Input } from "../../../../components/ui/Input";
import { Select } from "../../../../components/ui/Select";
import { ErrorState } from "../../../../components/ui/StateViews";
import { useI18n } from "../../../../lib/i18n";
import type { BotChannel } from "../../../../types";
import { ycloudConnectionState } from "../../channelConnectionState";
import { merchantSafeIntegrationError } from "../../utils";
import { MessengerSetupShell } from "./IntegrationSetupUi";
import { WhatsAppContactConfirmation } from "./WhatsAppContactConfirmation";

type YCloudSetupProps = { channel: BotChannel; canManage: boolean; onBack?: () => void };
type RecoveryAction = Parameters<typeof ycloudApi.recover>[1];

export function YCloudSetup(props: YCloudSetupProps) {
  return <YCloudChannelSetup key={props.channel.id} {...props} />;
}

function YCloudChannelSetup({ channel, canManage, onBack }: YCloudSetupProps) {
  const { t } = useI18n();
  const message = (key: string, values?: Record<string, string | number>) => t(`integrations.ycloud.${key}`, values);
  const queryClient = useQueryClient();
  const queryKey = ycloudStatusKey(channel.id);
  const [signupLink, setSignupLink] = useState<{ url: string; expiresAt: string } | null>(null);
  const [selectedMode, setSelectedMode] = useState<YCloudOnboardingType | null>(null);
  const [enteredNumber, setEnteredNumber] = useState<string | null>(null);
  const [contactsConfirmed, setContactsConfirmed] = useState(false);
  const [checking, setChecking] = useState(false);
  const status = useQuery({
    queryKey,
    queryFn: () => ycloudApi.status(channel.id),
    refetchInterval: ({ state: { data } }) =>
      data?.available && (data.status === "pending" || data.pending_binding_events || data.history?.pending_events) ? 5000 : false,
  });
  const data = status.data;
  const mode = selectedMode ?? data?.onboarding_type ?? "WHATSAPP_BUSINESS_PLATFORM";
  const phoneNumber = enteredNumber ?? data?.expected_phone_number ?? "";
  const normalizedNumber = phoneNumber.replace(/[\s()-]/g, "");
  const coexistence = mode === "WHATSAPP_BUSINESS_APP";
  const validNumber = /^\+[1-9][0-9]{7,14}$/.test(normalizedNumber);
  const connected = data?.status === "connected";
  const pending = data?.status === "pending" || Boolean(data?.pending_binding_events);
  const expired = data?.status === "expired" && !pending;
  const history = connected && data.onboarding_type === "WHATSAPP_BUSINESS_APP" ? data.history : undefined;
  const bindingNeedsAttention = Boolean(data?.error_code || data?.failed_binding_events);
  const wrongNumber = data?.error_code === "phone_number_mismatch";
  const canRetryBinding = canManage && data?.available && Boolean(data.failed_binding_events) &&
    !wrongNumber && data.error_code !== "payment_not_attached";
  const canContinue = !bindingNeedsAttention && signupLink && Date.parse(signupLink.expiresAt) === Date.parse(data?.expires_at ?? "") &&
    Date.parse(signupLink.expiresAt) > Date.now();

  const invalidate = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey }),
      queryClient.invalidateQueries({ queryKey: ["bot-channels"] }),
      queryClient.invalidateQueries({ queryKey: ["business-connectors"] }),
    ]);
  };
  const start = useMutation({
    mutationFn: async () => {
      const expectedNumber = coexistence ? normalizedNumber : "";
      const response = await ycloudApi.start(channel.id, mode, expectedNumber, coexistence ? contactsConfirmed : undefined);
      const url = new URL(response.onboarding_url);
      if (url.origin !== "https://connect.ycloud.com" || url.pathname !== "/open/whatsapp/onboard") {
        throw new Error("Invalid signup link");
      }
      return { response, expectedNumber, requestedMode: mode };
    },
    onSuccess: async ({ response, expectedNumber, requestedMode }) => {
      // The temporary credential lives only in the open card.
      await queryClient.cancelQueries({ queryKey });
      setSignupLink({ url: response.onboarding_url, expiresAt: response.expires_at });
      queryClient.setQueryData<YCloudStatus>(queryKey, current => current && {
        ...current,
        status: "pending",
        expires_at: response.expires_at,
        expected_phone_number: expectedNumber,
        onboarding_type: requestedMode,
        error_code: "",
        failed_binding_events: 0,
        pending_binding_events: 0,
      });
      await invalidate();
    },
  });
  const recover = useMutation({
    mutationFn: (action: RecoveryAction) => ycloudApi.recover(channel.id, action),
    onSuccess: async (_response, action) => {
      if (action === "cancel") {
        setSignupLink(null);
        start.reset();
      }
      await invalidate();
    },
  });
  const toggle = useMutation({
    mutationFn: (enabled: boolean) =>
      botChannelsApi.update({ id: channel.id, payload: { status: enabled ? "active" : "paused" } }),
    onSuccess: invalidate,
  });
  const busy = start.isPending || recover.isPending || toggle.isPending;
  const checkStatus = async () => {
    setChecking(true);
    await status.refetch();
    setChecking(false);
  };
  const checkButton = (variant: "primary" | "ghost" = "ghost") => (
    <Button type="button" variant={variant} size="lg" isLoading={checking} onClick={() => void checkStatus()}>
      {message("checkStatus")}
    </Button>
  );
  const connection = data ? ycloudConnectionState(data) : { key: "integrations.ycloud.statusUnavailable", tone: "warning" } as const;
  const error = status.isError ? message("statusReadFailed")
    : start.isError && !pending && !connected ? message("startFailed")
    : recover.isError && recover.variables !== "retry_history" ? message(recover.variables === "cancel" ? "cancelFailed" : "bindingRetryFailed")
    : toggle.isError ? merchantSafeIntegrationError(toggle.error, t, canManage) : null;
  const bindingErrorKey = data?.error_code === "payment_not_attached" ? "paymentPending"
    : wrongNumber ? "numberMismatch"
    : data?.error_code === "number_not_ready" ? "numberPending"
    : "confirmationFailed";

  return <MessengerSetupShell title="WhatsApp" logo="/integrations_logos/whatsapp.png"
    status={t(connection.key)} statusAtTop statusTone={connection.tone} description="" loading={status.isPending}
    canManage={canManage} inboxChannel="whatsapp" channelToggleVisible={connected}
    channelEnabled={data?.channel_status === "active"} channelToggleLoading={toggle.isPending}
    onToggleChannel={enabled => toggle.mutate(enabled)}
    error={error ? <ErrorState message={error} action={status.isError ? checkButton() : undefined} /> : null}
    afterControls={history ? <section aria-label={message("historyTitle")} className="space-y-2 border-t border-platforma-border pt-3">
          <h3 className="text-sm font-semibold text-platforma-text">{message("historyTitle")}</h3>
          <p className="text-sm text-platforma-subtle" role="status">
            {message("historyCount", { count: history.messages })}
            {history.pending_events ? ` ${message("historyPending")}` : null}
          </p>
          {history.failed_events ? <p className="text-sm text-platforma-danger" role="alert">
            {message("historyFailed")}
          </p> : null}
          {recover.isError && recover.variables === "retry_history" ? <p className="text-sm text-platforma-danger" role="alert">
            {message("historyRetryFailed")}
          </p> : null}
          {history.failed_events && canManage && data?.available ? <Button type="button" variant="secondary" size="lg"
            disabled={busy} isLoading={recover.isPending && recover.variables === "retry_history"}
            onClick={() => recover.mutate("retry_history")}>{message("retryHistory")}</Button> : null}
          {history.messages > 0 ? <p className="text-sm text-platforma-subtle">{message("attachmentsHelp")}</p> : null}
        </section> : null}>
    {data ? <div className="space-y-4" data-testid="ycloud-setup">
      {!data.available ? <p className="text-sm leading-6 text-platforma-text">{message("setupUnavailableHelp")}</p> : null}
      {connected ? <div className="space-y-1">
        {data.phone_number ? <p className="break-words text-lg font-semibold text-platforma-text">{data.phone_number}</p> : null}
        {history ? <p className="text-sm text-platforma-subtle">{message("appConnected")} {message("appReplyHelp")}</p> : null}
      </div> : pending ? <>
        {data.expected_phone_number ? <p className="break-words text-base font-semibold text-platforma-text">{data.expected_phone_number}</p> : null}
        <p className="text-sm leading-6 text-platforma-text">
          {bindingNeedsAttention ? message(bindingErrorKey)
            : message(canContinue ? "continueHelp" : "pendingHelp")}
        </p>
        {data.onboarding_type === "WHATSAPP_BUSINESS_APP" && !bindingNeedsAttention ? (
          <p className="text-sm leading-6 text-platforma-subtle">{message("appStartHelp")}</p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          {canManage && data.available && canContinue && signupLink ? <a
            className="platforma-focus-ring inline-flex min-h-11 max-w-full items-center gap-2 rounded-control bg-brand-500 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-600"
            href={signupLink.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
            {message("openSignup")}<ExternalLink size={16} aria-hidden="true" className="shrink-0" />
          </a> : null}
          {canRetryBinding ? <Button type="button" size="lg" disabled={busy}
            isLoading={recover.isPending && recover.variables === "retry_binding"}
            onClick={() => recover.mutate("retry_binding")}>{message("retryBinding")}</Button> : null}
          {!status.isError ? checkButton(!canContinue && !canRetryBinding && !wrongNumber ? "primary" : "ghost") : null}
          {canManage && data.available ? <Button type="button" variant={wrongNumber ? "primary" : "ghost"} size="lg" disabled={busy}
            onClick={() => recover.mutate("cancel")}>{message("cancelSetup")}</Button> : null}
        </div>
      </> : <>
        {expired ? <p className="text-sm leading-6 text-platforma-text">{message("expiredHelp")}</p> : null}
        <Select label={message("mode")} value={mode} disabled={!canManage || !data.available || busy}
          onChange={event => {
            setSelectedMode(event.target.value as YCloudOnboardingType);
            setContactsConfirmed(false);
          }}
          options={[
            { value: "WHATSAPP_BUSINESS_PLATFORM", label: message("apiMode") },
            { value: "WHATSAPP_BUSINESS_APP", label: message("appMode") },
          ]} />
        {coexistence ? <>
          <Input type="tel" autoComplete="tel" label={message("appNumber")} value={phoneNumber}
            onChange={event => setEnteredNumber(event.target.value)} disabled={!canManage || !data.available || busy}
            placeholder="+77010000000" error={phoneNumber && !validNumber ? message("invalidNumber") : undefined}
            aria-describedby={`ycloud-app-help-${channel.id}`} />
          <p className="text-sm leading-6 text-platforma-subtle" id={`ycloud-app-help-${channel.id}`}>{message("appStartHelp")}</p>
          <WhatsAppContactConfirmation checked={contactsConfirmed} onChange={setContactsConfirmed}
            disabled={!canManage || !data.available || busy} partner />
        </> : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="lg" disabled={!canManage || !data.available || busy || (coexistence && !validNumber)}
            isLoading={start.isPending} onClick={() => start.mutate()}>
            {message(expired ? "renewLink" : "createLink")}
          </Button>
          {expired && canRetryBinding ? <Button type="button" variant="secondary" size="lg" disabled={busy}
            isLoading={recover.isPending && recover.variables === "retry_binding"}
            onClick={() => recover.mutate("retry_binding")}>{message("retryBinding")}</Button> : null}
          {onBack ? <Button type="button" variant="ghost" size="lg" onClick={onBack}>{message("otherMethod")}</Button> : null}
        </div>
      </>}
    </div> : null}
  </MessengerSetupShell>;
}
