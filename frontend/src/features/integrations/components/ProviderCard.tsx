import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, RefreshCw, Send, ShieldCheck } from "lucide-react";

import { businessConnectorsApi, connectorSyncRunsApi, type BusinessConnectorPayload } from "../../../api/connectors";
import { Badge, type BadgeVariant } from "../../../components/ui/Badge";
import { Button } from "../../../components/ui/Button";
import { ErrorState } from "../../../components/ui/StateViews";
import { StatusNotice } from "../../../components/ui/StatusNotice";
import { Input } from "../../../components/ui/Input";
import { Modal } from "../../../components/ui/Modal";
import { useNotification } from "../../../components/notifications/NotificationProvider";
import { cn } from "../../../lib/cn";
import { useI18n } from "../../../lib/i18n";
import type { BusinessConnector, ConnectorCapability, Id } from "../../../types";
import { integrationProviderCatalog, type ProviderKey } from "../config/providerCatalog";
import { merchantSafeIntegrationError } from "../utils";
import { ImportPanel } from "./ImportPanel";
import { ConnectionCard } from "./ConnectionCard";
import { LogoMark } from "./setup/IntegrationSetupUi";
import { KaspiInlineSetup } from "./setup/KaspiSetup";
import { KaspiPricingInlineSetup } from "./setup/KaspiPricingSetup";
import { MoySkladInlineSetup, useMoySkladStatus } from "./setup/MoySkladSetup";
import { WildberriesInlineSetup } from "./setup/WildberriesSetup";
import { OzonInlineSetup } from "./setup/OzonSetup";

type Translate = ReturnType<typeof useI18n>["t"];

function readableStatus(status: string | undefined, t: Translate, fallback = t("integrations.status.notConnected")) {
  if (!status) return fallback;
  const labels: Record<string, string> = {
    active: "integrations.status.active",
    connected: "integrations.status.connected",
    draft: "integrations.status.draft",
    pending_request: "integrations.status.pendingRequest",
    provider_configuring: "integrations.status.providerConfiguring",
    setup_required: "integrations.status.setupRequired",
    needs_attention: "integrations.status.needsAttention",
    syncing: "integrations.status.syncing",
    disabled: "integrations.status.disabled",
    disconnected: "integrations.status.disconnected",
    error: "integrations.status.error",
    failed: "integrations.status.failed",
    expired_credentials: "integrations.status.expiredCredentials",
    roadmap: "integrations.status.roadmap",
    soon: "integrations.status.soon",
    request: "integrations.status.request",
    received: "integrations.status.received",
    processed: "integrations.status.processed",
    simulated: "integrations.status.simulated",
    applied: "integrations.status.applied",
    blocked: "integrations.status.blocked",
    ignored: "integrations.status.ignored",
    succeeded: "integrations.status.succeeded",
    running: "integrations.status.running",
    queued: "integrations.status.queued",
  };
  return labels[status] ? t(labels[status]) : status;
}

function statusVariant(status?: string): BadgeVariant {
  if (["connected", "active", "received", "processed", "succeeded"].includes(status || "")) return "success";
  if (["pending_request", "provider_configuring", "request"].includes(status || "")) return "info";
  if (["setup_required", "needs_attention", "syncing"].includes(status || "")) return "warning";
  if (["failed", "error", "expired_credentials"].includes(status || "")) return "danger";
  return "neutral";
}

function providerTitle(provider: ProviderKey, t: Translate, capability?: ConnectorCapability) {
  const catalogItem = integrationProviderCatalog.find((item) => item.provider === provider);
  return capability?.label || (catalogItem ? t(catalogItem.fallbackLabelKey) : provider);
}

function deriveProviderStatus({
  capability,
  connector,
}: {
  capability?: ConnectorCapability;
  connector?: BusinessConnector;
}) {
  if (connector?.status) return connector.status;
  if (capability?.availability === "roadmap" || capability?.launch_status === "roadmap") return "roadmap";
  if (capability?.availability === "request" || capability?.launch_status === "request") return "request";
  if (capability?.launch_status === "soon") return "soon";
  if (capability?.setup_state === "active" || capability?.availability === "included") return "setup_required";
  return "draft";
}

function readableConnectorError(message: string, t: Translate, canManage: boolean) {
  return merchantSafeIntegrationError(message, t, canManage);
}

export function ProviderCard({
  businessId,
  canManage,
  capability,
  connector,
  provider,
}: {
  businessId: Id;
  canManage: boolean;
  capability?: ConnectorCapability;
  connector?: BusinessConnector;
  provider: (typeof integrationProviderCatalog)[number];
}) {
  const { t } = useI18n();
  const showNotification = useNotification();
  const queryClient = useQueryClient();
  const [connectOpen, setConnectOpen] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [accountId, setAccountId] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [manualSetupOpen, setManualSetupOpen] = useState(false);
  const isPricingProvider = provider.provider === "kaspi_pricing";
  const isMoySklad = provider.provider === "moysklad";
  const moySklad = useMoySkladStatus(isMoySklad ? connector?.id : undefined);
  const status = isPricingProvider ? "setup_required" : deriveProviderStatus({ capability, connector });
  const title = providerTitle(provider.provider, t, capability);
  const primaryUse = t(provider.primaryUseKey);
  const isRequestProvider = ["whatsapp", "1c", "google_sheets", "email"].includes(String(provider.provider));

  const requestConnector = useMutation({
    mutationFn: () => {
      if (provider.provider === "whatsapp") {
        return businessConnectorsApi.requestWhatsApp({
          business: businessId,
          company_name: "PlatformaCRM merchant",
          phone_number: "+77000000000",
          contact_person: "",
          preferred_method: "not_sure",
          monthly_messages: 0,
          has_meta_assets: false,
          comment: "Request created from status center.",
        });
      }
      if (isPricingProvider) {
        throw new Error(t("integrations.card.kaspiPricingSeparateSetup"));
      }
      const payload: BusinessConnectorPayload = {
        business: businessId,
        provider: provider.provider as BusinessConnector["provider"],
        name: provider.requestName,
        capability: capability?.capability,
        auth_type: capability?.auth_type,
        scopes_json: [],
        config_json: {
          requested_from_ui: true,
          request_status: "pending_request",
          source: "integrations_status_center",
        },
      };
      if (connector) {
        return businessConnectorsApi.update({ id: connector.id, payload });
      }
      return businessConnectorsApi.create(payload);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["business-connectors"] });
    },
  });

  const healthCheck = useMutation({
    mutationFn: () => businessConnectorsApi.healthCheck(connector!.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["business-connectors"] });
    },
  });

  const saveGenericConfig = useMutation({
    mutationFn: () => {
      if (isPricingProvider) {
        throw new Error(t("integrations.card.kaspiPricingNoGenericConfig"));
      }
      const payload: BusinessConnectorPayload = {
        business: businessId,
        provider: provider.provider as BusinessConnector["provider"],
        name: provider.requestName,
        capability: capability?.capability,
        auth_type: capability?.auth_type || "token",
        scopes_json: [],
        config_json: {
          account_id: accountId,
          api_key: apiKey,
          webhook_secret: webhookSecret,
          configured_from_ui: true,
        },
      };
      if (connector) return businessConnectorsApi.update({ id: connector.id, payload });
      return businessConnectorsApi.create(payload);
    },
    onSuccess: () => {
      showNotification({ message: t("integrations.card.connectionSaved"), tone: "success" });
      setApiKey("");
      setWebhookSecret("");
      queryClient.invalidateQueries({ queryKey: ["business-connectors"] });
    },
  });

  const isConnected = ["connected", "active"].includes(status);
  const isUnavailable = ["roadmap", "soon"].includes(status);
  const syncRunsQuery = useQuery({
    queryKey: ["connector-sync-runs", connector?.id],
    queryFn: () => connectorSyncRunsApi.list({ connector: connector!.id }),
    enabled: Boolean(connector?.id),
    staleTime: 30_000,
  });

  const latestRun = syncRunsQuery.data?.[0];

  const retrySyncRun = useMutation({
    mutationFn: (runId: Id) => connectorSyncRunsApi.retry(runId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["business-connectors"] });
      queryClient.invalidateQueries({ queryKey: ["connector-sync-runs"] });
    },
  });

  const error = requestConnector.error || healthCheck.error || saveGenericConfig.error || retrySyncRun.error;
  const focusId = `provider-${businessId}-${provider.provider}`;

  if (isMoySklad) {
    const demo = moySklad.data?.demo_available;
    const disabled = moySklad.data && !moySklad.data.moysklad_enabled && !demo;
    const statusKey = demo ? "integrations.connections.demo" : disabled ? "integrations.connections.unavailable" : moySklad.error ? "integrations.status.needsAttention" : undefined;
    const badge = statusKey ? <Badge variant={disabled ? "neutral" : "warning"}>{t(statusKey)}</Badge>
      : connector && !moySklad.data ? null
        : <Badge variant={connector ? statusVariant(status) : "neutral"}>{connector ? readableStatus(status, t) : t("integrations.status.notConnected")}</Badge>;
    return <>
      <ConnectionCard title={title} description={t("integrations.connections.moySkladUse")}
        icon={<LogoMark logo={provider.logo} label={title} />} status={badge}
        action={t("integrations.card.configure")} actionId={focusId} disabled={!canManage} onOpen={() => setConnectOpen(true)} />
      <Modal title={<span className="flex items-center gap-2"><LogoMark logo={provider.logo} label={title} compact />{title}</span>}
        open={connectOpen} size="sm" focusReturnId={focusId} onClose={() => setConnectOpen(false)}>
        <MoySkladInlineSetup businessId={businessId} canManage={canManage} connector={connector} status={moySklad} />
      </Modal>
    </>;
  }

  const handlePrimaryAction = () => {
    setConnectOpen(true);
  };
  const primaryActionLabel = isConnected
    ? t("integrations.card.configure")
    : t("integrations.card.connect");

  const renderPrimaryButton = () => (
    <Button
      type="button"
      className="min-h-11 w-full"
      variant={isRequestProvider && !connector ? "secondary" : "primary"}
      aria-label={`${primaryActionLabel} ${title}`}
      disabled={!canManage || isUnavailable}
      onClick={handlePrimaryAction}
    >
      {primaryActionLabel}
      <ArrowUpRight size={16} aria-hidden="true" className="shrink-0" />
    </Button>
  );

  const frontContent = (
    <>
      <div className="flex items-center gap-3">
        <LogoMark logo={provider.logo} label={title} compact />
        <div className="min-w-0">
          <h2 className="break-words text-sm font-bold leading-5 text-platforma-text">{title}</h2>
          <Badge variant={statusVariant(status)} className="mt-1 leading-4">
            {readableStatus(status, t, t("integrations.status.notConnectedShort"))}
          </Badge>
        </div>
      </div>
      <div className="mt-3">{renderPrimaryButton()}</div>
    </>
  );

  const connectionDetails = (
    <>
      {connector?.last_error ? (
        <StatusNotice
          className="mt-2"
          compact
          tone="danger"
          title={readableConnectorError(connector.last_error, t, canManage)}
        />
      ) : null}

      {connector ? (
        latestRun ? (
          <div className="mt-2 rounded-control border border-platforma-border bg-surface-muted px-2.5 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-bold uppercase tracking-[0.12em] text-platforma-faint">
                {t("integrations.card.latestRun")}
              </span>
              <Badge variant={statusVariant(latestRun.status)} size="sm">
                {readableStatus(latestRun.status, t)}
              </Badge>
              <span className="text-xs font-semibold text-platforma-subtle">
                {new Date(latestRun.finished_at || latestRun.created_at).toLocaleString()}
              </span>
              {latestRun.status === "failed" ? (
                <Button
                  type="button"
                  variant="ghost"
                  className="min-h-11 px-3 text-sm"
                  disabled={!canManage}
                  isLoading={retrySyncRun.isPending}
                  onClick={() => retrySyncRun.mutate(latestRun.id)}
                >
                  <RefreshCw size={14} /> {t("integrations.card.retryRun")}
                </Button>
              ) : null}
            </div>
            {latestRun.error ? (
              <StatusNotice
                className="mt-2"
                compact
                tone="danger"
                title={readableConnectorError(latestRun.error, t, canManage)}
              />
            ) : null}
          </div>
        ) : syncRunsQuery.isSuccess ? (
          <div className="mt-2 rounded-control border border-platforma-border bg-surface-muted px-2.5 py-1.5 text-xs font-semibold text-platforma-subtle">
            {t("integrations.card.noRuns")}
          </div>
        ) : null
      ) : null}

      {error ? <div className="mt-2"><ErrorState message={merchantSafeIntegrationError(error, t, canManage)} /></div> : null}
    </>
  );

  return (
    <article
      className={cn(
        "min-w-0 rounded-card border border-platforma-border bg-surface-card p-4 shadow-xs",
      )}
    >
      {frontContent}

      <Modal title={t("integrations.card.connectionTitle", { title })} open={connectOpen} onClose={() => setConnectOpen(false)}>
        <div className="space-y-4">
          {connectionDetails}
          {provider.provider === "excel_csv" ? (
            <ImportPanel businessId={businessId} />
          ) : provider.provider === "kaspi" ? (
            <KaspiInlineSetup businessId={businessId} canManage={canManage} connector={connector} />
          ) : provider.provider === "kaspi_pricing" ? (
            <KaspiPricingInlineSetup businessId={businessId} canManage={canManage} />
          ) : provider.provider === "wildberries" ? (
            <WildberriesInlineSetup businessId={businessId} canManage={canManage} connector={connector} />
          ) : provider.provider === "ozon" ? (
            <OzonInlineSetup businessId={businessId} canManage={canManage} connector={connector} />
          ) : (
            <div className="space-y-4 rounded-card border border-platforma-border bg-surface-card p-4">
              <div>
                <p className="text-sm font-bold text-platforma-text">{title}</p>
                <p className="mt-1 text-sm font-semibold leading-6 text-platforma-subtle">{primaryUse}</p>
              </div>
              {provider.provider === "website" ? (
                <div className="rounded-control bg-surface-muted p-3 text-sm font-semibold text-platforma-subtle">
                  {t("integrations.card.websiteNoExtraData")}
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="rounded-control border border-brand-100 bg-brand-50 p-3">
                    <p className="text-sm font-bold text-brand-700">{t("integrations.card.simpleSetupTitle")}</p>
                    <p className="mt-1 text-sm font-semibold leading-6 text-brand-700">{t("integrations.card.simpleSetupText")}</p>
                  </div>
                  {canManage ? (
                    <button type="button" className="text-sm font-bold text-brand-700" onClick={() => setManualSetupOpen((value) => !value)}>
                      {manualSetupOpen ? t("integrations.setup.hideManualSetup") : t("integrations.card.manualSupportSetup")}
                    </button>
                  ) : null}
                  {manualSetupOpen && canManage ? (
                    <div className="space-y-3 rounded-card border border-platforma-border bg-surface-muted p-3">
                      <Input label={t("integrations.card.accountId")} value={accountId} onChange={(event) => setAccountId(event.target.value)} placeholder={t("integrations.card.accountIdPlaceholder")} />
                      <Input label={t("integrations.card.accessKey")} value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder={t("integrations.card.accessKeyPlaceholder")} type="password" passwordReveal={false} autoComplete="off" />
                      <Input label={t("integrations.card.webhookSecret")} value={webhookSecret} onChange={(event) => setWebhookSecret(event.target.value)} placeholder={t("common.optional")} type="password" passwordReveal={false} autoComplete="off" />
                    </div>
                  ) : null}
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                {provider.provider !== "website" && manualSetupOpen ? (
                  <Button type="button" disabled={!canManage || (!apiKey.trim() && !accountId.trim())} isLoading={saveGenericConfig.isPending} onClick={() => saveGenericConfig.mutate()}>
                    <ShieldCheck size={16} /> {t("common.save")}
                  </Button>
                ) : null}
                {connector ? (
                  <Button type="button" variant="secondary" disabled={!canManage} isLoading={healthCheck.isPending} onClick={() => healthCheck.mutate()}>
                    <RefreshCw size={16} /> {t("integrations.card.check")}
                  </Button>
                ) : null}
                {isRequestProvider && !connector ? (
                  <Button type="button" variant="secondary" disabled={!canManage} isLoading={requestConnector.isPending} onClick={() => requestConnector.mutate()}>
                    <Send size={16} /> {t("integrations.card.requestConnection")}
                  </Button>
                ) : null}
              </div>
            </div>
          )}
        </div>
      </Modal>
    </article>
  );
}
