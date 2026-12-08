import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { businessConnectorsApi } from "../../../api/connectors";
import { Badge } from "../../../components/ui/Badge";
import { Button } from "../../../components/ui/Button";
import { Input } from "../../../components/ui/Input";
import { Modal } from "../../../components/ui/Modal";
import { Select } from "../../../components/ui/Select";
import { ErrorState } from "../../../components/ui/StateViews";
import { useI18n } from "../../../lib/i18n";
import type { BusinessConnector, Id } from "../../../types";
import { ConnectionCard } from "./ConnectionCard";
import { LogoMark } from "./setup/IntegrationSetupUi";

export function OneCConnectionCard({ businessId, canManage, connector }: { businessId: Id; canManage: boolean; connector?: BusinessConnector }) {
  const { t } = useI18n();
  const cache = useQueryClient();
  const [open, setOpen] = useState(false);
  const [configuration, setConfiguration] = useState("accounting_kz_3");
  const [hosting, setHosting] = useState("fresh");
  const [contact, setContact] = useState("");
  const request = useMutation({
    mutationFn: () => businessConnectorsApi.create({
      business: businessId,
      provider: "1c",
      name: "1C",
      scopes_json: [],
      config_json: {
        requested_from_ui: true,
        request_status: "pending_request",
        source: "integrations_status_center",
        requested_configuration: configuration,
        requested_hosting: hosting,
        request_contact: contact.trim(),
      },
    }),
    onSuccess: async () => {
      setContact("");
      await cache.invalidateQueries({ queryKey: ["business-connectors", businessId] });
    },
  });
  const submitted = request.isSuccess || connector?.config_json?.request_status === "pending_request" || connector?.status === "pending_request";
  const title = t("integrations.provider.oneC");
  const focusId = `onec-connection-${businessId}`;
  const formId = focusId + "-form";
  const status = t(submitted ? "integrations.connections.requestSaved" : connector ? "integrations.connections.oneCConfigured" : "integrations.status.request");
  const action = t(connector || submitted ? "integrations.connections.details" : "integrations.connections.submitRequest");

  return <>
    <ConnectionCard title={title} description={t("integrations.connections.oneCUse")}
      icon={<LogoMark logo="/integrations_logos/1c.png" label={title} />}
      status={<Badge variant="info">{status}</Badge>} action={action} actionId={focusId} secondary disabled={!canManage}
      onOpen={() => { if (!request.isSuccess) request.reset(); setOpen(true); }} />
    <Modal title={<span className="flex items-center gap-2"><LogoMark logo="/integrations_logos/1c.png" label={title} compact />{title}</span>}
      open={open} size="sm" focusReturnId={focusId} onClose={() => { if (!request.isPending) setOpen(false); }}
      footer={<div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" disabled={request.isPending} onClick={() => setOpen(false)}>
          {t(connector || submitted ? "common.close" : "common.cancel")}
        </Button>
        {!connector && !submitted && <Button type="submit" form={formId} disabled={!canManage || !contact.trim()} isLoading={request.isPending}>
          {t("integrations.connections.submitRequest")}
        </Button>}
      </div>}>
      <div className="space-y-4">
        <Badge variant="info">{status}</Badge>
        <p className="text-sm text-platforma-subtle">{t(submitted ? "integrations.connections.requestSavedHint" : connector ? "integrations.connections.oneCConfiguredHint" : "integrations.connections.oneCHint")}</p>
        {!connector && !submitted && <form id={formId} className="space-y-3" onSubmit={event => {
          event.preventDefault();
          if (canManage && !request.isPending && contact.trim()) request.mutate();
        }}>
          <Select label={t("integrations.connections.configuration")} value={configuration} disabled={request.isPending}
            options={[{ value: "accounting_kz_3", label: t("integrations.connections.accountingKz") }, { value: "other", label: t("integrations.connections.otherConfiguration") }]}
            onChange={event => setConfiguration(event.target.value)} />
          <Select label={t("integrations.connections.hosting")} value={hosting} disabled={request.isPending}
            options={["fresh", "file", "server", "unknown"].map(value => ({ value, label: t(`integrations.connections.hosting.${value}`) }))}
            onChange={event => setHosting(event.target.value)} />
          <Input label={t("integrations.connections.contact")} placeholder={t("integrations.connections.contactPlaceholder")}
            value={contact} onChange={event => setContact(event.target.value)} required maxLength={254} disabled={request.isPending} />
          {request.error && <ErrorState error={request.error} />}
        </form>}
      </div>
    </Modal>
  </>;
}
