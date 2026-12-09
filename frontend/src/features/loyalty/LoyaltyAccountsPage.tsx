import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";

import { normalizeAppError } from "../../api/appError";
import { loyaltyProgramsApi } from "../../api/loyaltyPrograms";
import { ClientPicker } from "../../components/forms/ClientPicker";
import { usePageHeader } from "../../components/layout/PageHeaderContext";
import { Button } from "../../components/ui/Button";
import { Surface } from "../../components/ui/Card";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { formatDate } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Business, Id } from "../../types";
import { useAuth } from "../auth/AuthProvider";
import { LoyaltyReceiptPreviewDialog } from "./LoyaltyReceiptPreviewDialog";

export default function LoyaltyAccountsPage() {
  const { business, error, isLoading } = useActiveBusiness();
  const { user } = useAuth();
  const { t } = useI18n();
  const { setPageHeader } = usePageHeader();
  const [params] = useSearchParams();
  const rawProgram = params.get("program") ?? "";
  const program = Number(rawProgram);
  useEffect(() => {
    setPageHeader({ title: t("loyaltyAccounts.title") });
    return () => setPageHeader(null);
  }, [setPageHeader, t]);
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  return <section className="min-w-0 space-y-4">
    <h1 className="text-xl font-semibold lg:sr-only">{t("loyaltyAccounts.title")}</h1>
    <Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4" to="/app/loyalty/programs">
      {t("loyaltyPrograms.title")}
    </Link>
    {/^[1-9]\d*$/.test(rawProgram) && Number.isSafeInteger(program)
      ? <AccountsWorkspace business={business} user={user.id} program={program} key={`${business.id}:${user.id}:${program}`} />
      : <EmptyState title={t("loyaltyAccounts.chooseProgram")} />}
  </section>;
}

function AccountsWorkspace({ business, user, program }: { business: Business; user: Id; program: Id }) {
  const { t, language } = useI18n();
  const queryClient = useQueryClient();
  const [cursors, setCursors] = useState<(Id | undefined)[]>([undefined]);
  const [client, setClient] = useState("");
  const [clientFilter, setClientFilter] = useState("");
  const [prepared, setPrepared] = useState<Id>();
  const [previewAccount, setPreviewAccount] = useState<{ id: Id; client: Id }>();
  const attempt = useRef<{ client: string; revision: number; key: string } | null>(null);
  const cursor = cursors.at(-1);
  const selectedClient = clientFilter ? Number(clientFilter) : undefined;
  const queryKey = ["loyalty-customer-accounts", business.id, user, program];
  const report = useQuery({
    queryKey: [...queryKey, selectedClient, cursor],
    queryFn: ({ signal }) => loyaltyProgramsApi.customerAccounts(business.id, program, selectedClient, cursor, signal),
    retry: false, gcTime: 0, placeholderData: keepPreviousData,
  });
  const download = useMutation({
    mutationFn: ({ revision, filter }: { revision: string; filter: Id | undefined }) =>
      loyaltyProgramsApi.downloadCustomerAccounts(business.id, program, filter, revision),
  });
  const save = useMutation({
    mutationFn: ({ selected, revision }: { selected: string; revision: number }) => {
      if (attempt.current?.client !== selected || attempt.current.revision !== revision) {
        attempt.current = { client: selected, revision, key: crypto.randomUUID() };
      }
      return loyaltyProgramsApi.prepareCustomerAccount(business.id, program, Number(selected), revision, attempt.current.key);
    },
    onSuccess: async account => {
      setPrepared(account.id);
      setClient("");
      setCursors([undefined]);
      attempt.current = null;
      await queryClient.invalidateQueries({ queryKey });
    },
  });
  if (report.isPending) return <LoadingState />;
  if (report.error) return <ErrorState error={report.error} onReadRetry={() => report.refetch()} />;
  const data = report.data;
  if (data.state === "setup_required") return <StatusNotice tone="warning" title={t("loyaltyAccounts.setup")} />;
  const currentRevision = data.current_revision;
  const changed = normalizeAppError(save.error).status === 409;
  const downloadedVersionChanged = normalizeAppError(download.error).status === 409;
  const currentExport = report.isPlaceholderData ? undefined : data.export;
  const valid = /^[1-9]\d*$/.test(client) && Number.isSafeInteger(Number(client));
  function changeFilter(value: string) {
    setClientFilter(value);
    setCursors([undefined]);
    download.reset();
  }
  return <>
    <Surface as="section" padding="md" className="space-y-3">
      <h2 className="break-words font-semibold">{data.program_name ?? t("loyaltyAccounts.chooseProgram")}</h2>
      <p className="text-sm text-platforma-subtle">{t("loyaltyAccounts.scope")}</p>
      {data.can_edit && currentRevision !== null && <form className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_auto]"
        onSubmit={event => {
          event.preventDefault();
          if (!valid || changed || save.isPending) return;
          setPrepared(undefined);
          save.mutate({ selected: client, revision: currentRevision });
        }}>
        <ClientPicker label={t("common.client")} businessId={business.id} value={client}
          disabled={save.isPending} showClientNumber
          onChange={value => { setClient(value); setPrepared(undefined); save.reset(); }} />
        <Button type="submit" disabled={!valid || changed || report.isFetching} isLoading={save.isPending}>
          {t("loyaltyAccounts.prepare")}
        </Button>
      </form>}
      {prepared && <StatusNotice tone="success" title={t("loyaltyAccounts.preparedNumber", { id: prepared })} />}
      {save.error && (changed ? <StatusNotice tone="warning" title={t("loyaltyAccounts.changed")}
        action={<Button variant="secondary" isLoading={report.isFetching} onClick={() => {
          void report.refetch().then(result => { if (!result.error) save.reset(); });
        }}>{t("common.retry")}</Button>} /> : <ErrorState error={save.error} />)}
    </Surface>
    <div className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
      <ClientPicker label={t("loyaltyAccounts.clientFilter")} businessId={business.id}
        value={clientFilter} onChange={changeFilter} disabled={download.isPending || save.isPending} showClientNumber />
      <Button variant="secondary" disabled={!clientFilter || download.isPending || save.isPending}
        onClick={() => changeFilter("")}>{t("common.clearSelection")}</Button>
      {currentExport?.state === "ready" && <Button variant="secondary" isLoading={download.isPending}
        disabled={report.isFetching || save.isPending || downloadedVersionChanged}
        onClick={() => download.mutate({ revision: currentExport.revision, filter: selectedClient })}>
        {t("analyticsWorkspace.download")}
      </Button>}
    </div>
    {currentExport?.state === "too_many" && <StatusNotice tone="info"
      title={t("financeAccounts.exportLimit", { limit: currentExport.limit })} />}
    {download.error && (downloadedVersionChanged ? <StatusNotice tone="warning" title={t("loyaltyAccounts.exportChanged")}
      action={<Button variant="secondary" isLoading={report.isFetching} onClick={() => {
        void report.refetch().then(result => { if (!result.error) download.reset(); });
      }}>{t("common.retry")}</Button>} /> : <ErrorState error={download.error} />)}
    {report.isPlaceholderData ? <LoadingState /> : data.items.length === 0
      ? <EmptyState title={t(clientFilter ? "loyaltyAccounts.filterEmpty" : "loyaltyAccounts.empty")} /> :
      <ul className="space-y-2">{data.items.map(account => <li key={account.id}>
        <Surface padding="md" className="space-y-1">
          <h3 className="break-words font-semibold">{account.client_name} · № {account.client}</h3>
          <p className="text-sm">{t("loyaltyAccounts.preparedNumber", { id: account.id })}</p>
          <p className="text-sm text-platforma-subtle">
            {t("loyaltyPrograms.version", { revision: account.prepared_in_revision })} · {
              formatDate(account.created_at, business.timezone, language)}
          </p>
          {data.can_preview_receipts && <Button variant="secondary" onClick={() => setPreviewAccount(account)}>
            {t("loyaltyReceipt.title")}
          </Button>}
        </Surface>
      </li>)}</ul>}
    {!report.isPlaceholderData && (cursors.length > 1 || data.next) && <div className="flex flex-wrap gap-2">
      <Button variant="secondary" disabled={cursors.length < 2 || save.isPending}
        onClick={() => setCursors(cursors.slice(0, -1))}>{t("pagination.previous")}</Button>
      <Button variant="secondary" disabled={!data.next || save.isPending}
        onClick={() => setCursors([...cursors, data.next ?? undefined])}>{t("pagination.next")}</Button>
    </div>}
    {data.can_preview_receipts && previewAccount && <LoyaltyReceiptPreviewDialog business={business.id} program={program}
      user={user} account={previewAccount.id} client={previewAccount.client} close={() => setPreviewAccount(undefined)} />}
  </>;
}
