import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { googleIntegrationsApi } from "../../../api/googleIntegrations";
import { googleCalendarApi, type GoogleCalendarBinding } from "../../../api/googleCalendar";
import { Button } from "../../../components/ui/Button";
import { Badge, type BadgeVariant } from "../../../components/ui/Badge";
import { Modal } from "../../../components/ui/Modal";
import { Select } from "../../../components/ui/Select";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { useI18n } from "../../../lib/i18n";
import { useAuth } from "../../auth/AuthProvider";
import type { Id } from "../../../types";
import { ConnectionCard } from "./ConnectionCard";

export function GoogleCalendarCard({ businessId }: { businessId: Id }) {
  const { user } = useAuth();
  const { t, language } = useI18n();
  const cache = useQueryClient();
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState<"bind" | "disconnect" | "pause" | null>(null);
  const [resource, setResource] = useState("");
  const [calendar, setCalendar] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [selected, setSelected] = useState<GoogleCalendarBinding | null>(null);
  const [revokeFailed, setRevokeFailed] = useState(false);
  const key = ["google-calendar", user?.id, businessId];
  const connection = useQuery({ queryKey: [...key, "connection"],
    queryFn: () => googleIntegrationsApi.status(businessId, "google_calendar") });
  const id = connection.data?.id;
  const connected = connection.data?.status === "connected";
  const bindings = useQuery({ queryKey: [...key, id, "bindings"],
    queryFn: () => googleCalendarApi.bindings(id!), enabled: Boolean(id && connected), refetchInterval: connected && open ? 5000 : false });
  const calendars = useQuery({ queryKey: [...key, id, "calendars"], queryFn: () => googleCalendarApi.calendars(id!),
    enabled: Boolean(id && connected && dialog === "bind") });
  const reload = () => cache.invalidateQueries({ queryKey: key });
  const connect = useMutation({ mutationFn: () => googleIntegrationsApi.start(businessId, "google_calendar"),
    onSuccess: result => window.location.assign(result.authorization_url) });
  const bind = useMutation({ mutationFn: () => googleCalendarApi.bind(id!, Number(resource), calendar),
    onSuccess: async () => { setDialog(null); setResource(""); setCalendar(""); await reload(); } });
  const toggle = useMutation({ mutationFn: (item: GoogleCalendarBinding) => googleCalendarApi.enabled(id!, item.id, !item.enabled),
    onSuccess: async () => { setDialog(null); await reload(); } });
  const sync = useMutation({ mutationFn: (bindingId: string) => googleCalendarApi.sync(id!, bindingId), onSuccess: reload });
  const disconnect = useMutation({ mutationFn: () => googleIntegrationsApi.disconnect(id!),
    onSuccess: async result => { setDialog(null); setRevokeFailed(!result.google_revoked); await reload(); } });
  const busy = connect.isPending || bind.isPending || toggle.isPending || sync.isPending || disconnect.isPending;
  const prefix = `google-calendar-${businessId}`;
  const error = connection.error || bindings.error || connect.error || toggle.error || sync.error;
  const requestedBinding = bindings.data?.bindings.find(item => item.id === sync.variables);
  const refreshPending = sync.isSuccess && requestedBinding && (!requestedBinding.last_sync_at
    || new Date(requestedBinding.last_sync_at).getTime() < sync.submittedAt);
  const unavailable = connection.data?.enabled === false || bindings.data?.enabled === false;
  const needsAttention = Boolean(connection.error || bindings.error || bindings.data?.bindings.some(item => item.enabled && (item.error_code || (item.last_sync_at && item.stale))));
  const active = bindings.data?.bindings.filter(item => item.enabled) ?? [];
  const hasSynced = active.some(item => item.last_sync_at && !item.pending);
  const allPaused = Boolean(bindings.data?.bindings.length && !active.length);
  const status = unavailable ? "integrations.connections.unavailable" : needsAttention ? "integrations.status.needsAttention"
    : !connected ? "integrations.status.notConnected" : allPaused ? "googleCalendar.paused"
      : hasSynced ? "integrations.status.connected" : active.length ? "googleCalendar.pending" : "integrations.status.setupRequired";
  const tone: BadgeVariant = unavailable || !connected && !needsAttention ? "neutral" : needsAttention ? "warning" : hasSynced ? "success" : "info";
  const badge = (connection.data || connection.error) && <Badge variant={tone}>{t(status)}</Badge>;
  const description = t("integrations.connections.calendarUse");
  const openBinding = () => { setResource(""); setCalendar(""); setConfirmed(false); bind.reset(); setDialog("bind"); };
  return <>
    <ConnectionCard title="Google Calendar" description={description} status={badge} actionId={prefix}
      icon={<img src="/integrations_logos/google-calendar.svg" alt="" width={36} height={36} />}
      action={t(unavailable ? "integrations.connections.details" : connected ? "integrations.card.configure" : "integrations.card.connect")}
      secondary={unavailable} onOpen={() => {
        setOpen(true);
        if (connected && !unavailable && bindings.data?.bindings.length === 0) openBinding();
      }} />
    <Modal open={open && !dialog} title="Google Calendar" size={connected ? "md" : "sm"} focusReturnId={prefix}
      onClose={() => { if (!busy) setOpen(false); }}
      footer={!connected && !unavailable && connection.data && !connection.error ? <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" disabled={busy} onClick={() => setOpen(false)}>{t("common.cancel")}</Button>
        <Button type="button" isLoading={connect.isPending} onClick={() => connect.mutate()}>{t("integrations.connections.signInGoogle")}</Button>
      </div> : undefined}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2"><p className="text-sm text-platforma-subtle">{description}</p>{badge}</div>
        {connection.isLoading || bindings.isLoading ? <LoadingState /> : null}
        {error ? <ErrorState error={error} action={<Button disabled={busy} onClick={() => { if (connect.error) connect.mutate(); else { toggle.reset(); sync.reset(); void reload(); } }}>{t("common.retry")}</Button>} /> : null}
        {!connected && connection.data?.enabled === false && <p role="status" className="text-sm">{t("googleCalendar.serverDisabled")}</p>}
        {connected && !connection.error && <>
          <p className="break-words text-sm">{connection.data?.email}</p>
          {bindings.data && !bindings.data.enabled && <p role="status" className="text-sm">{t("googleCalendar.serverDisabled")}</p>}
          <div className="flex flex-wrap gap-2">
            <Button id={`${prefix}-bind`} data-focus-return-id={`${prefix}-bind`} disabled={busy || !bindings.data?.enabled}
              onClick={openBinding}>{t("googleCalendar.add")}</Button>
            <Button id={`${prefix}-disconnect`} data-focus-return-id={`${prefix}-disconnect`} variant="ghost" disabled={busy}
              onClick={() => { disconnect.reset(); setDialog("disconnect"); }}>{t("googleSheets.disconnect")}</Button>
          </div>
          {bindings.data?.bindings.length === 0 && <p className="text-sm text-platforma-muted">{t("googleCalendar.empty")}</p>}
          {bindings.data?.bindings.map(item => <div key={item.id} className="space-y-2 border-t border-platforma-border pt-3">
            <p className="break-words text-sm font-medium">{item.resource_name}: {item.calendar_name || t("googleCalendar.calendar")}</p>
            <p className="text-sm" role="status">{t(!item.enabled ? "googleCalendar.paused" : item.error_code || (item.last_sync_at && item.stale) ? "googleCalendar.failed" : !item.last_sync_at || item.pending ? "googleCalendar.pending" : "googleCalendar.synced")}</p>
            {item.last_sync_at && <p className="text-sm text-platforma-muted">{t("googleCalendar.lastSync", { time: new Date(item.last_sync_at).toLocaleString(language) })}</p>}
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" disabled={busy || !item.enabled || !bindings.data?.enabled} onClick={() => sync.mutate(item.id)}>{t("googleCalendar.sync")}</Button>
              <Button id={`${prefix}-${item.id}`} data-focus-return-id={`${prefix}-${item.id}`} variant="ghost" disabled={busy || (!item.enabled && !bindings.data?.enabled)}
                onClick={() => { toggle.reset(); setSelected(item); if (item.enabled) setDialog("pause"); else toggle.mutate(item); }}>{t(item.enabled ? "googleCalendar.pause" : "googleCalendar.resume")}</Button>
            </div>
          </div>)}
          {refreshPending && <p role="status" className="text-sm">{t("googleCalendar.queued")}</p>}
        </>}
        {revokeFailed && <p role="alert" className="text-sm">{t("googleSheets.revokeFailed")} <a className="underline" href="https://myaccount.google.com/connections" target="_blank" rel="noopener noreferrer">{t("googleSheets.googleAccess")}</a></p>}
      </div>
    </Modal>
    <Modal open={dialog === "bind"} title="Google Calendar" size="sm" focusReturnId={prefix} onClose={() => { if (!busy) setDialog(null); }}
      footer={<div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="secondary" disabled={busy} onClick={() => setDialog(null)}>{t("common.cancel")}</Button>
        <Button disabled={busy || unavailable || !resource || !calendar || !confirmed || Boolean(calendars.error)} isLoading={bind.isPending} onClick={() => bind.mutate()}>
          {t("integrations.connections.linkCalendar")}
        </Button></div>}>
      <div className="space-y-4">
        <p className="break-words rounded-control bg-surface-muted px-3 py-2 text-sm">{connection.data?.email}</p>
        {calendars.isLoading ? <LoadingState /> : null}
        {calendars.error ? <ErrorState error={calendars.error} action={<Button onClick={() => void calendars.refetch()}>{t("common.retry")}</Button>}/> : null}
        <Select label={t("googleCalendar.specialist")} value={resource} onChange={event => { setResource(event.target.value); setConfirmed(false); }} disabled={busy}
          options={[{value: "", label: t("googleCalendar.choose")}, ...(bindings.data?.specialists.map(item => ({value: item.id, label: item.name})) ?? [])]} />
        <Select label={t("googleCalendar.calendar")} value={calendar} onChange={event => { setCalendar(event.target.value); setConfirmed(false); }} disabled={busy || calendars.isLoading}
          options={[{value: "", label: t("googleCalendar.choose")}, ...(calendars.data?.map(item => ({value: item.id, label: `${item.name} (${item.timezone})`})) ?? [])]} />
        {calendars.data?.length === 0 && <p role="status" className="text-sm">{t("googleCalendar.noCalendars")}</p>}
        <p className="text-sm">{t("googleCalendar.confirm")}</p>
        <label className="flex items-center gap-2 text-sm font-semibold">
          <input type="checkbox" checked={confirmed} disabled={busy || !resource || !calendar}
            onChange={event => setConfirmed(event.target.checked)} className="size-4 shrink-0 accent-brand-700" />
          {t("integrations.connections.allowTransfer")}
        </label>
        {bind.error ? <ErrorState error={bind.error} /> : null}
      </div>
    </Modal>
    <Modal open={dialog === "pause"} title={t("googleCalendar.pause")} focusReturnId={prefix} onClose={() => { if (!busy) setDialog(null); }}>
      <div className="space-y-4"><p>{t("googleCalendar.pauseConfirm")}</p>{toggle.error ? <ErrorState error={toggle.error} /> : null}
        <Button disabled={busy || !selected} onClick={() => { if (selected) toggle.mutate(selected); }}>{t("googleCalendar.pause")}</Button></div>
    </Modal>
    <Modal open={dialog === "disconnect"} title={t("googleSheets.disconnect")} focusReturnId={prefix} onClose={() => { if (!busy) setDialog(null); }}>
      <div className="space-y-4"><p>{t("googleCalendar.disconnectConfirm")}</p>{disconnect.error ? <ErrorState error={disconnect.error} /> : null}
        {connection.data?.retention_enabled && <p>{t("googleCalendar.retentionNotice")}</p>}
        <Button variant="danger" disabled={busy} isLoading={disconnect.isPending} onClick={() => disconnect.mutate()}>{t("googleSheets.disconnect")}</Button></div>
    </Modal>
  </>;
}
