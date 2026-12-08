import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DatabaseZap, RefreshCw, ShieldCheck } from "lucide-react";

import { businessConnectorsApi } from "../../../../api/connectors";
import { getApiErrorMessage } from "../../../../api/client";
import { Button } from "../../../../components/ui/Button";
import { Badge } from "../../../../components/ui/Badge";
import { ErrorState } from "../../../../components/ui/StateViews";
import { StatusNotice } from "../../../../components/ui/StatusNotice";
import { Input } from "../../../../components/ui/Input";
import { useNotification } from "../../../../components/notifications/NotificationProvider";
import { useI18n } from "../../../../lib/i18n";
import { formatDateTime } from "../../../../lib/format";
import type { BusinessConnector, Id } from "../../../../types";
import { merchantSafeIntegrationError } from "../../utils";

export function useMoySkladStatus(connectorId?: Id) {
  return useQuery({
    queryKey: ["moysklad-status", connectorId],
    queryFn: () => businessConnectorsApi.moyskladStatus(Number(connectorId)),
    enabled: Boolean(connectorId),
    refetchInterval: (query) => {
      const state = query.state.data?.latest_pull?.status;
      return state === "queued" || state === "running" ? 2000 : 15000;
    },
  });
}

export function MoySkladInlineSetup({
  businessId,
  canManage,
  connector,
  status,
}: {
  businessId: Id;
  canManage: boolean;
  connector?: BusinessConnector;
  status: ReturnType<typeof useMoySkladStatus>;
}) {
  const { t } = useI18n();
  const showNotification = useNotification();
  const queryClient = useQueryClient();
  const [accessToken, setAccessToken] = useState("");
  const [entities, setEntities] = useState<string[]>(Array.isArray(connector?.config_json?.entities) ? connector?.config_json?.entities as string[] : ["products", "stock", "sales", "clients"]);
  const [showAdvanced, setShowAdvanced] = useState(false);

  function setNotice(message: string | null, tone: "success" | "info" | "warning" | "danger" = "success") {
    if (!message) return;
    showNotification({ message, tone });
  }

  const saveConfig = useMutation({
    mutationFn: () => businessConnectorsApi.configureMoySklad({
      business: businessId,
      accessToken,
      entities,
      pageSize: Number(connector?.config_json?.page_size || 50),
    }),
    onSuccess: () => {
      setAccessToken("");
      setNotice(t("integrations.moysklad.accessSaved"));
      queryClient.invalidateQueries({ queryKey: ["business-connectors"] });
      queryClient.invalidateQueries({ queryKey: ["moysklad-status"] });
    },
  });

  const testConnection = useMutation({
    mutationFn: () => businessConnectorsApi.moyskladTestConnection(Number(connector?.id)),
    onSuccess: (data) => {
      setNotice(data.ok ? (data.mock ? t("integrations.mock.connectionChecked") : t("integrations.moysklad.connectionChecked")) : merchantSafeIntegrationError(data.reason, t), data.ok ? "success" : "warning");
      queryClient.invalidateQueries({ queryKey: ["business-connectors"] });
      queryClient.invalidateQueries({ queryKey: ["moysklad-status", connector?.id] });
    },
  });

  const syncData = useMutation({
    mutationFn: () => businessConnectorsApi.moyskladSync(Number(connector?.id)),
    onSuccess: (data) => {
      setNotice(data.ok ? (data.mock ? t("integrations.mock.syncLoaded", { count: data.events.length }) : t("integrations.moysklad.queued")) : merchantSafeIntegrationError(data.reason, t), data.ok ? "success" : "warning");
      queryClient.invalidateQueries({ queryKey: ["business-events"] });
      queryClient.invalidateQueries({ queryKey: ["business-connectors"] });
      queryClient.invalidateQueries({ queryKey: ["connector-sync-runs"] });
      queryClient.invalidateQueries({ queryKey: ["moysklad-status", connector?.id] });
    },
  });

  const toggleEntity = (entity: string) => {
    setEntities((current) => current.includes(entity) ? current.filter((item) => item !== entity) : [...current, entity]);
  };

  const error = saveConfig.error || testConnection.error || syncData.error || status.error;
  const tokenConfigured = Boolean(status.data?.access_token_configured || connector?.config_json?.access_token_configured);
  const runsInMockMode = Boolean(status.data?.demo_available);
  const providerDisabled = status.data && !status.data.moysklad_enabled && !runsInMockMode;
  const latestPull = status.data?.latest_pull;
  const syncInProgress = latestPull?.status === "queued" || latestPull?.status === "running";
  const requestBusy = saveConfig.isPending || testConnection.isPending || syncData.isPending;
  const unsavedToken = Boolean(accessToken.trim());

  useEffect(() => {
    if (latestPull?.status === "succeeded" || latestPull?.status === "failed") {
      void queryClient.invalidateQueries({ queryKey: ["business-connectors", businessId] });
    }
  }, [businessId, latestPull?.id, latestPull?.status, queryClient]);

  return (
    <div className="space-y-4">
      {error ? <ErrorState message={merchantSafeIntegrationError(getApiErrorMessage(error), t)} /> : null}
      {runsInMockMode ? <div className="space-y-2">
        <Badge variant="warning">{t("integrations.connections.demo")}</Badge>
        <p className="text-sm text-platforma-muted">{t("integrations.connections.demoHint")}</p>
      </div> : null}
      {providerDisabled ? <StatusNotice compact tone="warning" title={t("integrations.moysklad.disabled")} /> : null}
      {syncInProgress ? <StatusNotice compact tone="info" title={t("integrations.moysklad.queued")} /> : null}
      {latestPull?.status === "succeeded" && status.data?.moysklad_enabled ? <StatusNotice compact tone="success" title={t("integrations.moysklad.dataLoaded", { count: latestPull.events_processed })} /> : null}
      {latestPull?.status === "failed" ? <ErrorState message={merchantSafeIntegrationError(latestPull.error, t)} /> : null}

      <Input
        label={t("integrations.connections.token")}
        value={accessToken}
        onChange={(event) => setAccessToken(event.target.value)}
        placeholder={tokenConfigured ? t("integrations.setupAction.accessKeyReplacePlaceholder") : t("integrations.moysklad.accessKeyPlaceholder")}
        type="password"
        passwordReveal={false}
        name="moysklad-access-token"
        autoComplete="new-password"
        disabled={requestBusy}
      />
      <a href="https://dev.moysklad.ru/doc/api/remap/1.2/" target="_blank" rel="noopener noreferrer"
        className="inline-block text-sm font-semibold text-brand-700 underline underline-offset-2">{t("integrations.connections.tokenHelp")}</a>
      <p className="text-sm text-platforma-muted">{t("integrations.moysklad.readOnlyNotice")}</p>

      <button type="button" className="text-sm font-black text-brand-700" onClick={() => setShowAdvanced((value) => !value)}>
        {showAdvanced ? t("integrations.setupAction.hideAdvanced") : t("integrations.setupAction.showAdvanced")}
      </button>
      {showAdvanced ? (
        <div className="space-y-3 rounded-2xl bg-white p-3">
          <div className="grid gap-2 sm:grid-cols-2">
            {[
              ["products", t("integrations.moysklad.entity.products")],
              ["stock", t("integrations.moysklad.entity.stock")],
              ["sales", t("integrations.moysklad.entity.sales")],
              ["clients", t("integrations.moysklad.entity.clients")],
            ].map(([value, label]) => (
              <label key={value} className="flex items-center gap-2 rounded-xl border border-platforma-border px-3 py-2 text-sm font-bold text-platforma-subtle">
                <input type="checkbox" className="h-4 w-4 rounded-sm border-platforma-control" disabled={requestBusy}
                  checked={entities.includes(value)} onChange={() => toggleEntity(value)} />
                {label}
              </label>
            ))}
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap justify-end gap-2 border-t border-platforma-border pt-4">
        <Button type="button" variant="secondary" disabled={!canManage || !connector || !tokenConfigured || providerDisabled || unsavedToken || requestBusy} isLoading={testConnection.isPending} onClick={() => testConnection.mutate()}>
          <RefreshCw size={16} /> {t("integrations.connections.checkAccess")}
        </Button>
        {tokenConfigured && <Button type="button" variant="secondary" disabled={!canManage || !connector || providerDisabled || syncInProgress || unsavedToken || requestBusy} isLoading={syncData.isPending} onClick={() => syncData.mutate()}>
          <DatabaseZap size={16} /> {t("integrations.moysklad.loadData")}
        </Button>}
        <Button type="button" disabled={!canManage || !entities.length || (!unsavedToken && !(tokenConfigured && showAdvanced)) || requestBusy} isLoading={saveConfig.isPending} onClick={() => saveConfig.mutate()}>
          <ShieldCheck size={16} /> {t(unsavedToken || !tokenConfigured ? "integrations.connections.saveToken" : "common.save")}
        </Button>
      </div>

      {status.data?.moysklad_enabled && status.data.last_sync_at ? <p className="text-xs text-platforma-muted">
        {t("integrations.moysklad.lastSuccessfulSync")} · {formatDateTime(status.data.last_sync_at)}
      </p> : null}
    </div>
  );
}
