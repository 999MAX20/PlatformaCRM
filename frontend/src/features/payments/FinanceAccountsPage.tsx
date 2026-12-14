import { FinanceScreen, Records, Segments } from "../analytics/finance/FinancePanels";
import { Figure, FinanceBranch } from "../analytics/finance/FinanceControls";
import { useFinanceAccess } from "../analytics/finance/FinanceWorkspace";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { normalizeAppError } from "../../api/appError";
import { financeAccountKinds, financeAccountsApi, type FinanceAccountCursor, type FinanceAccountDraft,
  type FinanceAccountKind } from "../../api/financeAccounts";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { formatMoney } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Business, Id } from "../../types";
import { useAuth } from "../auth/AuthProvider";

export default function FinanceAccountsPage() {
  const { business, isLoading, error } = useActiveBusiness();
  const { user } = useAuth();
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  return <AccountsWorkspace key={`${business.id}:${user.id}`} business={business.id} user={user.id} context={business} />;
}

function AccountsWorkspace({ business, user, context }: { business: Id; user: Id; context: Business }) {
  const access = useFinanceAccess(context);
  const { t, language } = useI18n();
  const [params] = useSearchParams();
  const [kind, setKind] = useState(() => financeAccountKinds.find(value => value === params.get("kind")));
  const [branch, setBranch] = useState<Id | undefined>(() => {
    const value = Number(params.get("branch"));
    return Number.isSafeInteger(value) && value > 0 ? value : undefined;
  });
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
  const selectKind = (value: FinanceAccountKind | "") => {
    setKind(value || undefined);
    setCursors([undefined]);
    download.reset();
  };
  return <FinanceScreen title={t("financeAccounts.title")} busy={report.isFetching} actions={<>
    <FinanceBranch branches={data?.branches ?? []} value={branch?.toString()} disabled={download.isPending}
      onApply={value => { setBranch(Number(value) || undefined); setCursors([undefined]); download.reset(); }} />
        {data?.can_manage && <Button onClick={() => setEditing(true)}>{t("financeAccounts.create")}</Button>}
  </>}>
    <div className="fin-stats fin-totals">{financeAccountKinds.map(value => {
      const rows = data?.items.filter(row => row.kind === value);
      const complete = data && !data.next && cursors.length === 1 && (!kind || kind === value);
      return <Figure key={value} title={t(`financeAccounts.${value}`)}
        value={complete && rows ? String(rows.length) : "—"} hint={t("fin.accountList")}
        active={kind === value} onClick={download.isPending ? undefined : () => selectKind(kind === value ? "" : value)} />;
    })}</div>
    <section className="fin-group">
      <div className="fin-bar"><h2>{t("fin.accountList")}</h2><div className="fin-tools">
        <Segments label={t("financeAccounts.kind")} value={kind ?? ""} disabled={download.isPending}
          options={[{ value: "", label: t("common.all") }, ...financeAccountKinds.map(value => ({
            value, label: t(`financeAccounts.${value}`),
          }))]} onChange={selectKind} />
        {exportStatus?.state === "ready" && <Button variant="secondary" isLoading={download.isPending}
          disabled={report.isFetching || Boolean(changed)}
          onClick={() => download.mutate(exportStatus.revision)}>{t("analyticsWorkspace.download")}</Button>}
      </div></div>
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
        <Records label={t("fin.accountList")} rows={data.items} rowKey={row => row.kind + ":" + row.id} columns={[
          { title: t("financeExpenses.account"), cell: row => <><strong>{row.name}</strong><span className="fin-caption-line">#{row.id} · {row.currency}</span></> },
          { title: t("branches.branch"), cell: row => row.branch_name || t("branches.all") },
          { title: t("financeAccounts.kind"), cell: row => t(`financeAccounts.${row.kind}`) },
          { title: t("fin.openingBalance"), numeric: true, cell: row => row.balance === null
            ? <span className="fin-note">{t("financeAccounts.unverified")}</span> : formatMoney(row.balance, row.currency, language) },
          { title: t("fin.actions"), cell: row => row.kind === "cash" && access.cash
            ? <Link to={"/app/finance/shifts" + (row.branch ? "?branch_id=" + row.branch : "")} className="fin-ctrl">{t("cashShifts.title")}</Link> : "—" },
        ]} />}
      {(cursors.length > 1 || data.next) && <div className="fin-bar">
        <Button variant="secondary" disabled={cursors.length < 2} onClick={() => setCursors(current => current.slice(0, -1))}>{t("pagination.previous")}</Button>
        <Button variant="secondary" disabled={!data.next} onClick={() => setCursors(current => [...current, data.next ?? undefined])}>{t("pagination.next")}</Button>
      </div>}
      {editing && <AccountEditor business={business} branches={data.branches} onClose={() => setEditing(false)}
        onSave={() => { setEditing(false); void report.refetch(); }} />}
    </>}
    </section>
    <div className="fin-tools">
        {data && <Link className="fin-ctrl" to="/app/finance/expenses/drafts">{t("financeExpenses.title")}</Link>}
        {data && <Link className="fin-ctrl" to="/app/finance/transfers/drafts">{t("financeTransfers.title")}</Link>}
    </div>
  </FinanceScreen>;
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
  const formId = useId();
  return <Modal open title={t("financeAccounts.create")} onClose={close} fitVisualViewport footer={
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" type="button" disabled={mutation.isPending} onClick={close}>{t("common.cancel")}</Button>
        <Button type="submit" form={formId} isLoading={mutation.isPending}>{t("common.save")}</Button>
      </div>
  }>
    <form id={formId} className="fin-editor space-y-3" onSubmit={event => { event.preventDefault(); if (!mutation.isPending) mutation.mutate(); }}>
      <Input required label={t("management.name")} maxLength={120} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} />
      <Select label={t("financeAccounts.kind")} value={draft.kind} options={(["bank", "transit"] as const).map(value => ({ value, label: t(`financeAccounts.${value}`) }))}
        onChange={event => setDraft({ ...draft, kind: event.target.value as FinanceAccountDraft["kind"] })} />
      <Select label={t("branches.branch")} value={draft.branch ?? ""} options={[{ value: "", label: t("branches.all") }, ...branches.map(row => ({ value: row.id, label: row.name }))]}
        onChange={event => setDraft({ ...draft, branch: event.target.value ? Number(event.target.value) : null })} />
      {mutation.error && <ErrorState error={mutation.error} />}
    </form>
  </Modal>;
}
