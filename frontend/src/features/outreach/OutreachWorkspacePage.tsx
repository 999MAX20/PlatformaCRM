import { ArrowRight, ChevronRight, Plus, Search } from "lucide-react";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router";

import { outreachCampaignsApi, outreachWorkspaceApi, type ServiceCampaign } from "../../api/outreach";
import { SectionForbidden } from "../../app/routeGuards";
import { useActionConfirm } from "../../components/actions/ActionConfirmProvider";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { Input } from "../../components/ui/Input";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { Tabs } from "../../components/ui/Tabs";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { useDebouncedValue } from "../../hooks/useDebouncedValue";
import { useI18n } from "../../lib/i18n";
import { canViewOutreachCampaigns, hasPermission } from "../../lib/permissions";
import type { Id, OutreachCampaign } from "../../types";
import { useAuth } from "../auth/AuthProvider";
import AppointmentMessagesPage from "./AppointmentMessagesPage";
import { CampaignPager } from "./OutreachAudience";
import { OutreachComposer } from "./OutreachComposer";
import { OutreachContacts } from "./OutreachContacts";

const statuses = ["draft", "ready", "scheduled", "running", "sent", "cancelled"] as const;
const tableCell = "min-w-0 px-3 py-2 text-sm";
type TabName = "campaigns" | "automation" | "contacts";

export default function OutreachWorkspacePage() {
  const { business, isLoading } = useActiveBusiness();
  const { user } = useAuth();
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  if (isLoading) return <LoadingState scope="page" />;
  if (!business || !user) return <ErrorState message={t("outreach.noBusiness")} />;
  const campaigns = canViewOutreachCampaigns(user, business.id);
  const automation = hasPermission(user, business.id, "clinic_messages", "view");
  const manage = campaigns && hasPermission(user, business.id, "notifications", "manage");
  if (!campaigns && !automation) return <SectionForbidden message={t("outreach.workspace.denied")} />;

  const requestedTab = params.get("tab");
  const requestedCampaign = Number(params.get("campaign"));
  const campaignId = Number.isSafeInteger(requestedCampaign) && requestedCampaign > 0 ? requestedCampaign : null;
  const composing = params.get("compose") === "1" && !campaignId;
  const tab: TabName = requestedTab === "automation" || requestedTab === "contacts" || requestedTab === "campaigns"
    ? requestedTab
    : campaignId || composing || campaigns ? "campaigns" : "automation";
  if (tab === "automation" ? !automation : !campaigns || (tab === "campaigns" && composing && !manage)) {
    return <SectionForbidden />;
  }
  const open = (id: Id) => setParams({ campaign: String(id) });
  const close = () => setParams({});

  return <div className="min-w-0 space-y-5 pb-8" key={`${user.id}:${business.id}`}>
    <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2 border-b border-platforma-border">
      <Tabs appearance="underline" idPrefix="outreach-workspace" ariaLabel={t("outreach.title")} value={tab}
        options={[
          ...(campaigns ? [{ value: "campaigns" as const, label: t("outreach.workspace.campaigns") }] : []),
          ...(automation ? [{ value: "automation" as const, label: t("outreach.workspace.templates") }] : []),
          ...(campaigns ? [{ value: "contacts" as const, label: t("outreach.contacts.tab") }] : []),
        ]}
        className="-mb-px max-w-full"
        onChange={(next) => { if (next !== tab) setParams({ tab: next }); }} />
    </div>
    <div role="tabpanel" id={`outreach-workspace-panel-${tab}`} aria-labelledby={`outreach-workspace-tab-${tab}`}>
      {tab === "automation" ? <AppointmentMessagesPage /> : tab === "contacts" ? (
        <OutreachContacts businessId={business.id} userId={user.id} canPreviewImport={hasPermission(user, business.id, "clients", "create")} />
      ) : composing ? (
        <OutreachComposer business={business} userId={user.id} onClose={close} onLaunch={open} />
      ) : campaignId ? (
        <CampaignDetail key={campaignId} business={business} userId={user.id} campaignId={campaignId} manage={manage} onClose={close} onLaunch={open} />
      ) : <CampaignIndex businessId={business.id} userId={user.id} onOpen={open}
        onCreate={manage ? () => setParams({ compose: "1" }) : undefined} />}
    </div>
  </div>;
}

function CampaignIndex({ businessId, userId, onOpen, onCreate }: {
  businessId: Id; userId: Id; onOpen: (id: Id) => void; onCreate?: () => void;
}) {
  const { t, language } = useI18n();
  const [term, setTerm] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<Id>();
  const q = useDebouncedValue(term.trim());
  const list = useQuery({ queryKey: ["outreach-workspace", userId, businessId, q, status, page],
    queryFn: () => outreachWorkspaceApi.list(businessId, { q, status, page }) });
  const date = new Intl.DateTimeFormat(language, { day: "numeric", month: "short" });
  const campaigns = list.data?.campaigns ?? [];
  const selected = campaigns.find(({ id }) => id === selectedId) ?? campaigns[0];

  return <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-2xl font-semibold">{t("outreach.workspace.campaignListTitle")}</h2>
      {onCreate ? <Button onClick={onCreate}><Plus size={18} aria-hidden="true" />{t("outreach.createCampaign")}</Button> : null}
    </div>
    <div className="grid min-w-0 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(16rem,21rem)]">
    <Card variant="outlined" className="min-w-0 overflow-hidden">
    <div className="grid gap-2 border-b border-platforma-border p-4 sm:grid-cols-[minmax(12rem,24rem)_minmax(10rem,15rem)]">
      <Input aria-label={t("outreach.workspace.searchCampaigns")} placeholder={t("outreach.workspace.searchCampaigns")}
        leftIcon={<Search size={17} />} value={term} maxLength={150} onChange={(event) => { setTerm(event.target.value); setPage(1); }} />
      <Select portal aria-label={t("outreach.workspace.status")} value={status}
        options={[{ value: "", label: t("outreach.workspace.allStatuses") }, ...statuses.map((entry) => ({ value: entry, label: t(`outreach.status.${entry}`) }))]}
        onChange={(event) => { setStatus(event.target.value); setPage(1); }} />
    </div>
    {list.isPending ? <LoadingState /> : list.isError ? <div className="p-4"><ErrorState error={list.error} onReadRetry={() => void list.refetch()} /></div> : (
      <div>
        {campaigns.length ? <div className="overflow-hidden">
          <table className="block w-full text-start md:table">
            <thead className="sr-only bg-surface-muted md:not-sr-only md:table-header-group">
              <tr className="border-b border-platforma-border text-start text-platforma-subtle">
                {[t("outreach.workspace.campaign"), t("outreach.workspace.status"), t("outreach.workspace.recipients"),
                  t("outreach.workspace.updated"), t("outreach.workspace.campaignAction")].map((label) => (
                  <th key={label} scope="col" className={`${tableCell} text-start font-medium`}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody className="block divide-y divide-platforma-border md:table-row-group">
              {campaigns.map((campaign) => <tr key={campaign.id} className="grid grid-cols-[minmax(0,1fr)_auto] pb-2 md:table-row">
                <th scope="row" className={`${tableCell} col-span-2 text-start md:w-2/5`}>
                  <button type="button" className={`platforma-focus-ring min-h-8 break-words text-start font-semibold hover:underline ${selected?.id === campaign.id ? "text-brand-700" : ""}`}
                    aria-pressed={selected?.id === campaign.id} onClick={() => setSelectedId(campaign.id)}>{campaign.name}</button>
                </th>
                <td className={tableCell}><CampaignStatus status={campaign.status} /></td>
                <td className={`${tableCell} tabular-nums`}><span className="md:sr-only">{t("outreach.workspace.recipients")}{" "}</span>{campaign.selected_count ?? "–"}</td>
                <td className={`${tableCell} self-center text-platforma-subtle`}><time dateTime={campaign.updated_at}>{date.format(new Date(campaign.updated_at))}</time></td>
                <td className={`${tableCell} py-0 text-end md:text-start`}>
                  <Button type="button" variant="ghost" size="sm" aria-label={t("outreach.workspace.openNamedCampaign", { name: campaign.name })}
                    onClick={() => onOpen(campaign.id)}><ChevronRight size={16} aria-hidden="true" /></Button>
                </td>
              </tr>)}
            </tbody>
          </table>
        </div> : <div className="p-4"><EmptyState title={t(q || status ? "common.noResults" : "outreach.workspace.empty")} /></div>}
        <div className="flex flex-wrap items-center justify-between gap-x-3 border-t border-platforma-border px-3 py-2 text-sm text-platforma-subtle">
          <p aria-live="polite">{t("outreach.workspace.campaignCount", { count: list.data.count })}</p>
          <CampaignPager page={page} hasMore={list.data.hasMore} setPage={setPage} />
        </div>
      </div>
    )}
    </Card>
    {selected ? <Card variant="outlined" padding="md" className="min-w-0 space-y-3" aria-label={t("outreach.workspace.selectedCampaign")}>
      <CampaignStatus status={selected.status} />
      <h3 className="break-words text-lg font-semibold">{selected.name}</h3>
      <dl className="grid grid-cols-2 gap-3 text-sm">
        <div><dt className="text-platforma-subtle">{t("outreach.workspace.recipients")}</dt>
          <dd className="font-semibold tabular-nums">{selected.selected_count ?? "–"}</dd></div>
        <div><dt className="text-platforma-subtle">{t("outreach.workspace.updated")}</dt>
          <dd className="font-semibold"><time dateTime={selected.updated_at}>{date.format(new Date(selected.updated_at))}</time></dd></div>
      </dl>
      <Button variant="secondary" className="w-full" onClick={() => onOpen(selected.id)}>
        {t(selected.status === "draft"
          ? "outreach.workspace.continueDraft" : "outreach.workspace.openCampaign")}
        <ArrowRight size={16} aria-hidden="true" />
      </Button>
    </Card> : null}
    </div>
  </div>;
}

function CampaignStatus({ status }: { status: ServiceCampaign["status"] }) {
  const { t } = useI18n();
  const variant = status === "sent" ? "success" : status === "running" || status === "scheduled" ? "primary" : "neutral";
  return <Badge variant={variant}>{t(status === "sent" ? "outreach.workspace.completed" : `outreach.status.${status}`)}</Badge>;
}

type Business = { id: Id; name: string };

function CampaignDetail({ business, userId, campaignId, manage, onClose, onLaunch }:
  { business: Business; userId: Id; campaignId: Id; manage: boolean; onClose: () => void; onLaunch: (id: Id) => void }) {
  const { t } = useI18n();
  const cache = useQueryClient();
  const confirm = useActionConfirm();
  const key = ["outreach-campaign", userId, business.id, campaignId];
  const detail = useQuery({ queryKey: key, queryFn: () => outreachWorkspaceApi.campaign(business.id, campaignId) });
  const campaign = detail.data;
  const draft = campaign?.status === "draft";
  const stats = useQuery({ queryKey: [...key, "stats"], queryFn: () => outreachCampaignsApi.stats(campaignId),
    enabled: Boolean(campaign && !draft), refetchInterval: 15_000 });
  const reconcile = useMutation({ mutationFn: async (cancel: boolean) => {
    if (cancel) await outreachCampaignsApi.cancel(campaignId);
    else await outreachCampaignsApi.refreshStatus(campaignId);
  }, onSuccess: () => Promise.all([cache.invalidateQueries({ queryKey: key }), cache.invalidateQueries({ queryKey: ["outreach-workspace", userId, business.id] })]) });

  if (detail.isPending) return <LoadingState />;
  if (detail.isError || !campaign) return <ErrorState error={detail.error} onReadRetry={() => void detail.refetch()} />;
  if (draft && manage && Array.isArray(campaign.draft_client_ids)) {
    return <OutreachComposer business={business} userId={userId} campaign={campaign} onClose={onClose} onLaunch={onLaunch} />;
  }
  const status = stats.data?.status ?? campaign.status;
  const canCancel = manage && (status === "scheduled" || status === "running");
  async function cancel() {
    const result = await confirm({ title: t("outreach.workspace.cancelCampaign"), description: t("outreach.workspace.cancelDescription"),
      confirmLabel: t("outreach.workspace.cancelCampaign"), cancelLabel: t("common.back"), tone: "danger" });
    if (result.confirmed) reconcile.mutate(true);
  }
  return <div className="max-w-4xl space-y-5">
    <Button variant="ghost" onClick={onClose}>{t("outreach.workspace.backToCampaigns")}</Button>
    <div className="flex flex-wrap items-center gap-3"><h2 className="break-all text-2xl font-semibold">{campaign.name}</h2><CampaignStatus status={status} /></div>
    <div className="rounded-card border border-platforma-border bg-surface-card p-4">
      <h3 className="font-semibold">{t("outreach.message")}</h3>
      <p className="mt-2 whitespace-pre-wrap break-words text-sm text-platforma-subtle">{campaign.message_text || "–"}</p>
    </div>
    {stats.isPending && !draft ? <LoadingState /> : stats.isError ? <ErrorState error={stats.error} onReadRetry={() => void stats.refetch()} /> : stats.data ? (
      <dl className="grid grid-cols-2 gap-3 rounded-card border border-platforma-border bg-surface-card p-4 sm:grid-cols-3">
        {[[t("outreach.workspace.pending"), stats.data.pending], [t("outreach.workspace.sent"), stats.data.sent],
          [t("outreach.workspace.delivered"), stats.data.delivered], [t("outreach.workspace.read"), stats.data.read],
          [t("outreach.workspace.failed"), stats.data.failed], [t("outreach.workspace.skipped"), stats.data.skipped]].map(([label, value]) => (
          value === undefined ? null : <div key={label}><dt className="text-sm text-platforma-subtle">{label}</dt><dd className="text-xl font-semibold tabular-nums">{value}</dd></div>
        ))}
      </dl>
    ) : null}
    {reconcile.isError ? <ErrorState error={reconcile.error} /> : null}
    {!draft ? <div className="flex flex-wrap gap-2">
      <Button variant="secondary" isLoading={reconcile.isPending} onClick={() => reconcile.mutate(false)}>{t("common.refresh")}</Button>
      {canCancel ? <Button variant="danger" disabled={reconcile.isPending} onClick={() => void cancel()}>{t("outreach.workspace.cancelCampaign")}</Button> : null}
    </div> : null}
  </div>;
}
