import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { normalizeAppError } from "../../api/appError";
import { financeAccountKinds, financeAccountsApi, type FinanceAccountCursor, type FinanceAccountDraft,
  type FinanceAccountKind } from "../../api/financeAccounts";
import { usePageHeader } from "../../components/layout/PageHeaderContext";
import { Button } from "../../components/ui/Button";
import { Surface } from "../../components/ui/Card";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { formatMoney } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { useAuth } from "../auth/AuthProvider";

const linkStyle = "platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4";

export default function FinanceAccountsPage() {
  const { business, isLoading, error } = useActiveBusiness();
  const { user } = useAuth();
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  return <AccountsWorkspace key={`${business.id}:${user.id}`} business={business.id} user={user.id} />;
}

function AccountsWorkspace({ business, user }: { business: Id; user: Id }) {
  const { t, language } = useI18n();
  const { setPageHeader } = usePageHeader();
  const [kind, setKind] = useState<FinanceAccountKind>();
  const [branch, setBranch] = useState<Id>();
  const [cursors, setCursors] = useState<(FinanceAccountCursor | undefined)[]>([undefined]);
  const [editing, setEditing] = useState(false);
  const cursor = cursors.at(-1);
  const report = useQuery({ queryKey: ["finance-accounts", business, user, kind, branch, cursor, "with-export"],
    queryFn: ({ signal }) => financeAccountsApi.list(business, kind, branch, cursor, signal, { includeExport: true }),
    retry: false, gcTime: 0 });
  const download = useMutation({
    mutationFn: (revision: string) => financeAccountsApi.download(business, kind, branch, revision),
  });
  const data = report.error ? undefined : report.data;
  const exportStatus = data?.export;
  const changed = download.error && normalizeAppError(download.error).status === 409;
  useEffect(() => {
    setPageHeader({ title: t("financeAccounts.title") });
    return () => setPageHeader(null);
  }, [setPageHeader, t]);
  return <section className="min-w-0 space-y-4">
    <h1 className="text-xl font-semibold lg:sr-only">{t("financeAccounts.title")}</h1>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-x-4">
        <Link className={linkStyle} to="/app/settings#finance-capabilities">{t("settings.section.finance-capabilities")}</Link>
        {data && <Link className={linkStyle} to="/app/finance/expenses/drafts">{t("financeExpenses.title")}</Link>}
        {data && <Link className={linkStyle} to="/app/finance/transfers/drafts">{t("financeTransfers.title")}</Link>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {exportStatus?.state === "ready" && <Button variant="secondary" isLoading={download.isPending}
          disabled={report.isFetching || Boolean(changed)}
          onClick={() => download.mutate(exportStatus.revision)}>{t("analyticsWorkspace.download")}</Button>}
        {data?.can_manage && <Button onClick={() => setEditing(true)}>{t("financeAccounts.create")}</Button>}
      </div>
    </div>
    <div className="grid gap-3 sm:grid-cols-2">
      <Select label={t("branches.branch")} value={branch ?? ""} disabled={download.isPending}
        options={[{ value: "", label: t("branches.all") }, ...(data?.branches ?? []).map(row => ({ value: row.id, label: row.name }))]}
        onChange={event => {
          setBranch(event.target.value ? Number(event.target.value) : undefined);
          setCursors([undefined]);
          download.reset();
        }} />
      <Select label={t("financeAccounts.kind")} value={kind ?? ""} disabled={download.isPending}
        options={[{ value: "", label: t("common.all") }, ...financeAccountKinds.map(value => ({
        value, label: t(`financeAccounts.${value}`),
      }))]} onChange={event => {
        setKind((event.target.value || undefined) as FinanceAccountKind | undefined);
        setCursors([undefined]);
        download.reset();
      }} />
    </div>
    {report.isPending && <LoadingState />}
    {report.error && <ErrorState error={report.error} onReadRetry={() => report.refetch()} retrying={report.isFetching} />}
    {data && <>
      {exportStatus?.state === "too_many" && <StatusNotice tone="info"
        title={t("financeAccounts.exportLimit", { limit: exportStatus.limit })} />}
      {download.error && (changed ? <StatusNotice tone="warning" title={t("financeAccounts.exportChanged")}
        action={<Button variant="secondary" isLoading={report.isFetching} onClick={() => {
          void report.refetch().then(result => { if (!result.error) download.reset(); });
        }}>{t("common.retry")}</Button>} /> : <ErrorState error={download.error} />)}
      {data.items.length === 0 ? <EmptyState title={t("financeAccounts.empty")} /> :
        <ul className="space-y-3">{data.items.map(account => <li key={`${account.kind}:${account.id}`}>
          <Surface padding="md" className="grid gap-3 sm:grid-cols-[2fr_1fr_auto] sm:items-center">
            <div className="min-w-0">
              <h2 className="break-words font-semibold">{account.name}</h2>
              <p className="mt-1 break-words text-sm text-platforma-subtle">{t(`financeAccounts.${account.kind}`)} · {account.branch_name || t("branches.all")} · {account.currency}</p>
            </div>
            <p className="text-sm text-platforma-subtle">{account.balance === null ? t("financeAccounts.unverified") : formatMoney(account.balance, account.currency, language)}</p>
            {account.kind === "cash" && <Link to="/app/finance/shifts" className={linkStyle}>{t("cashShifts.title")}</Link>}
          </Surface>
        </li>)}</ul>}
      {(cursors.length > 1 || data.next) && <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={cursors.length < 2} onClick={() => setCursors(current => current.slice(0, -1))}>{t("pagination.previous")}</Button>
        <Button variant="secondary" disabled={!data.next} onClick={() => setCursors(current => [...current, data.next ?? undefined])}>{t("pagination.next")}</Button>
      </div>}
      {editing && <AccountEditor business={business} branches={data.branches} onClose={() => setEditing(false)}
        onSave={() => { setEditing(false); void report.refetch(); }} />}
    </>}
  </section>;
}

function AccountEditor({ business, branches, onClose, onSave }: { business: Id; branches: { id: Id; name: string }[];
  onClose: () => void; onSave: () => void }) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<FinanceAccountDraft>({ name: "", kind: "bank", branch: null });
  const attempt = useRef<{ value: string; key: string } | null>(null);
  const mutation = useMutation({ mutationFn: () => {
    const value = JSON.stringify(draft);
    if (attempt.current?.value !== value) attempt.current = { value, key: crypto.randomUUID() };
    return financeAccountsApi.create(business, draft, attempt.current.key);
  }, onSuccess: onSave });
  const close = () => { if (!mutation.isPending) onClose(); };
  return <Modal open title={t("financeAccounts.create")} onClose={close}>
    <form className="space-y-3" onSubmit={event => { event.preventDefault(); if (!mutation.isPending) mutation.mutate(); }}>
      <Input required label={t("management.name")} maxLength={120} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} />
      <Select label={t("financeAccounts.kind")} value={draft.kind} options={(["bank", "transit"] as const).map(value => ({ value, label: t(`financeAccounts.${value}`) }))}
        onChange={event => setDraft({ ...draft, kind: event.target.value as FinanceAccountDraft["kind"] })} />
      <Select label={t("branches.branch")} value={draft.branch ?? ""} options={[{ value: "", label: t("branches.all") }, ...branches.map(row => ({ value: row.id, label: row.name }))]}
        onChange={event => setDraft({ ...draft, branch: event.target.value ? Number(event.target.value) : null })} />
      {mutation.error && <ErrorState error={mutation.error} />}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" type="button" disabled={mutation.isPending} onClick={close}>{t("common.cancel")}</Button>
        <Button type="submit" isLoading={mutation.isPending}>{t("common.save")}</Button>
      </div>
    </form>
  </Modal>;
}
