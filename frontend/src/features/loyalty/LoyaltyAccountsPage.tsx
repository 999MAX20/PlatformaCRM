import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";

import { normalizeAppError } from "../../api/appError";
import { loyaltyProgramsApi } from "../../api/loyaltyPrograms";
import { ClientPicker } from "../../components/forms/ClientPicker";
import { usePageHeader } from "../../components/layout/PageHeaderContext";
import { Button } from "../../components/ui/Button";
import { Surface } from "../../components/ui/Card";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { useActiveBusiness, useBusinesses } from "../../hooks/useBusiness";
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
  const kind = params.get("audience") === "b2b" ? "company" : "customer";
  const title = t(kind === "company" ? "loyaltyAccounts.companyTitle" : "loyaltyAccounts.title");
  useEffect(() => {
    setPageHeader({ title });
    return () => setPageHeader(null);
  }, [setPageHeader, title]);
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  return <section className="min-w-0 space-y-4">
    <h1 className="text-xl font-semibold lg:sr-only">{title}</h1>
    <Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4" to="/app/loyalty/programs">
      {t("loyaltyPrograms.title")}
    </Link>
    {/^[1-9]\d*$/.test(rawProgram) && Number.isSafeInteger(program)
      ? <AccountsWorkspace business={business} user={user.id} program={program} kind={kind}
          key={`${business.id}:${user.id}:${program}:${kind}`} />
      : <EmptyState title={t(kind === "company" ? "loyaltyAccounts.chooseCompanyProgram" : "loyaltyAccounts.chooseProgram")} />}
  </section>;
}

function CompanyPicker({ business, user, label, value, disabled, onChange }: {
  business: Id; user: Id; label: string; value: string; disabled: boolean; onChange: (value: string) => void;
}) {
  const { t } = useI18n();
  const available = useBusinesses().data ?? [];
  const companies = available.filter(item => item.id !== business && item.owner === user &&
    (item.status === "active" || item.status === "trial"));
  return <Select label={label} value={value} disabled={disabled || !companies.length}
    options={[{ value: "", label: t(companies.length ? "loyaltyAccounts.chooseCompany" : "loyaltyAccounts.noCompany") },
      ...companies.map(item => ({ value: item.id, label: `${item.name} · № ${item.id}` }))]}
    onChange={event => onChange(event.target.value)} />;
}

function AccountsWorkspace({ business, user, program, kind }: {
  business: Business; user: Id; program: Id; kind: "customer" | "company";
}) {
  const { t, language } = useI18n();
  const queryClient = useQueryClient();
  const [cursors, setCursors] = useState<(Id | undefined)[]>([undefined]);
  const [recipient, setRecipient] = useState("");
  const [recipientFilter, setRecipientFilter] = useState("");
  const [prepared, setPrepared] = useState<Id>();
  const [previewAccount, setPreviewAccount] = useState<{ id: Id; client: Id }>();
  const attempt = useRef<{ recipient: string; revision: number; key: string } | null>(null);
  const cursor = cursors.at(-1);
  const selectedRecipient = recipientFilter ? Number(recipientFilter) : undefined;
  const company = kind === "company";
  const queryKey = [`loyalty-${kind}-accounts`, business.id, user, program];
  const report = useQuery({
    queryKey: [...queryKey, selectedRecipient, cursor],
    queryFn: ({ signal }) => loyaltyProgramsApi.accounts(kind, business.id, program, selectedRecipient, cursor, signal),
    retry: false, gcTime: 0, placeholderData: keepPreviousData,
  });
  const download = useMutation({
    mutationFn: ({ revision, filter }: { revision: string; filter: Id | undefined }) =>
      loyaltyProgramsApi.downloadAccounts(kind, business.id, program, filter, revision),
  });
  const save = useMutation({
    mutationFn: ({ selected, revision }: { selected: string; revision: number }) => {
      if (attempt.current?.recipient !== selected || attempt.current.revision !== revision) {
        attempt.current = { recipient: selected, revision, key: crypto.randomUUID() };
      }
      return loyaltyProgramsApi.prepareAccount(kind, business.id, program, Number(selected), revision, attempt.current.key);
    },
    onSuccess: async account => {
      setPrepared(account.id);
      setRecipient("");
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
  const valid = /^[1-9]\d*$/.test(recipient) && Number.isSafeInteger(Number(recipient));
  function changeRecipient(value: string) {
    setRecipient(value);
    setPrepared(undefined);
    save.reset();
  }
  function changeFilter(value: string) {
    setRecipientFilter(value);
    setCursors([undefined]);
    download.reset();
  }
  return <>
    <Surface as="section" padding="md" className="space-y-3">
      <h2 className="break-words font-semibold">{data.program_name ?? t(company ? "loyaltyAccounts.chooseCompanyProgram" : "loyaltyAccounts.chooseProgram")}</h2>
      <p className="text-sm text-platforma-subtle">{t(company ? "loyaltyAccounts.companyScope" : "loyaltyAccounts.scope")}</p>
      {data.can_edit && currentRevision !== null && <form className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_auto]"
        onSubmit={event => {
          event.preventDefault();
          if (!valid || changed || save.isPending) return;
          setPrepared(undefined);
          save.mutate({ selected: recipient, revision: currentRevision });
        }}>
        {company
          ? <CompanyPicker label={t("loyaltyAccounts.company")} business={business.id} user={user}
              value={recipient} disabled={save.isPending} onChange={changeRecipient} />
          : <ClientPicker label={t("common.client")} businessId={business.id} value={recipient}
              disabled={save.isPending} showClientNumber onChange={changeRecipient} />}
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
      {company
        ? <CompanyPicker label={t("loyaltyAccounts.companyFilter")} business={business.id} user={user}
            value={recipientFilter} onChange={changeFilter} disabled={download.isPending || save.isPending} />
        : <ClientPicker label={t("loyaltyAccounts.clientFilter")} businessId={business.id}
            value={recipientFilter} onChange={changeFilter} disabled={download.isPending || save.isPending} showClientNumber />}
      <Button variant="secondary" disabled={!recipientFilter || download.isPending || save.isPending}
        onClick={() => changeFilter("")}>{t("common.clearSelection")}</Button>
      {currentExport?.state === "ready" && <Button variant="secondary" isLoading={download.isPending}
        disabled={report.isFetching || save.isPending || downloadedVersionChanged}
        onClick={() => download.mutate({ revision: currentExport.revision, filter: selectedRecipient })}>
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
      ? <EmptyState title={t(recipientFilter
          ? company ? "loyaltyAccounts.companyFilterEmpty" : "loyaltyAccounts.filterEmpty"
          : "loyaltyAccounts.empty")} /> :
      <ul className="space-y-2">{data.items.map(account => <li key={account.id}>
        <Surface padding="md" className="space-y-1">
          <h3 className="break-words font-semibold">{"beneficiary" in account
            ? `${account.beneficiary_name} · № ${account.beneficiary}`
            : `${account.client_name} · № ${account.client}`}</h3>
          <p className="text-sm">{t("loyaltyAccounts.preparedNumber", { id: account.id })}</p>
          <p className="text-sm text-platforma-subtle">
            {t("loyaltyPrograms.version", { revision: account.prepared_in_revision })} · {
              formatDate(account.created_at, business.timezone, language)}
          </p>
          {"beneficiary" in account && <p className="text-sm">{t("loyaltyAccounts.pointsUnit")}</p>}
          {"client" in account && data.can_preview_receipts && <Button variant="secondary" onClick={() => setPreviewAccount(account)}>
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
