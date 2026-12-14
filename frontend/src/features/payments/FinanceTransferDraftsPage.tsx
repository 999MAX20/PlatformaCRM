import { FinanceScreen, FinanceSearch, Records } from "../analytics/finance/FinancePanels";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { Link } from "react-router";
import { financeAccountsApi, type FinanceAccount, type FinanceAccountCursor } from "../../api/financeAccounts";
import { financeTransfersApi, type TransferAccount, type TransferDraftInput } from "../../api/financeTransfers";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { Textarea } from "../../components/ui/Textarea";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { dateInTimeZone, formatDate, formatMoney } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Business, Id } from "../../types";
import { useAuth } from "../auth/AuthProvider";

function accountReference(account: FinanceAccount): TransferAccount {
  return { type: account.kind === "cash" ? "cash" : "account", id: account.id };
}

function accountValue(account: FinanceAccount): string {
  const reference = accountReference(account);
  return `${reference.type}:${reference.id}`;
}

export default function FinanceTransferDraftsPage() {
  const { business, isLoading, error } = useActiveBusiness();
  const { user } = useAuth();
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  return <TransferWorkspace key={`${business.id}:${user.id}`} business={business} user={user.id} />;
}

function TransferWorkspace({ business, user }: { business: Business; user: Id }) {
  const { t, language } = useI18n();
  const queryClient = useQueryClient();
  const [cursors, setCursors] = useState<(Id | undefined)[]>([undefined]);
  const [editing, setEditing] = useState(false);
  const before = cursors.at(-1);
  const queryKey = ["finance-transfer-drafts", business.id, user] as const;
  const report = useQuery({
    queryKey: [...queryKey, before],
    queryFn: ({ signal }) => financeTransfersApi.list(business.id, before, signal),
    retry: false,
    gcTime: 0,
  });
  const data = report.error ? undefined : report.data;

  const [search, setSearch] = useState("");
  const choices = useTransferAccounts(business, user, Boolean(data?.can_manage && data.state === "ready"));
  const selectable = new Set(choices.data?.pages.flatMap(page => page.items.map(accountValue))).size >= 2;
  const rows = data?.items.filter(row => [row.reason, row.source.name, row.destination.name,
    row.source.branch_name, row.destination.branch_name].join(" ").toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())) ?? [];
  return <FinanceScreen title={t("fin.transfers")} busy={report.isFetching} actions={data?.can_manage &&
    <Button disabled={!selectable || data.state !== "ready" || !!choices.error} onClick={() => setEditing(true)}>{t("financeTransfers.create")}</Button>}>
    <div className="fin-info"><p>{t("financeTransfers.scope")}</p>
      <Link className="fin-ctrl" to="/app/finance/accounts">{t("financeAccounts.title")}</Link></div>
    {data?.can_manage && data.state === "ready" && !editing && (choices.error
      ? <ErrorState error={choices.error} onReadRetry={() => choices.isFetchNextPageError ? choices.fetchNextPage() : choices.refetch()} />
      : !selectable && choices.data && (choices.hasNextPage
        ? <Button variant="secondary" isLoading={choices.isFetching} onClick={() => void choices.fetchNextPage()}>{t("financeTransfers.moreAccounts")}</Button>
        : <p className="fin-info">{t("financeTransfers.needAccounts")}</p>))}
    <section className="fin-group"><div className="fin-bar"><h2>{t("fin.transferList")}</h2>
      <FinanceSearch label={t("fin.pageFind")} value={search} onChange={setSearch} /></div>
    {report.isPending && <LoadingState />}
    {report.error && <ErrorState error={report.error} onReadRetry={() => report.refetch()} retrying={report.isFetching} />}
    {data?.state === "setup_required" && <EmptyState title={t("financeTransfers.setupRequired")} />}
    {data?.state === "ready" && <>
      {!rows.length ? <EmptyState title={t(search.trim() ? "common.noResults" : "financeTransfers.empty")} /> :
        <Records label={t("fin.transferList")} rows={rows} rowKey={row => row.id} columns={[
          { title: t("financeTransfers.reason"), cell: row => <div><strong>{row.reason}</strong>
            <p className="fin-caption-line">{formatDate(row.transfer_date, "UTC", language)}</p></div> },
          ...(["source", "destination"] as const).map(side => ({ title: t(`financeTransfers.${side}`),
            cell: (row: typeof rows[number]) => <div>{row[side].name}<p className="fin-caption-line">
              {t(`financeAccounts.${row[side].kind}`)} · {row[side].branch_name || t("branches.all")}</p></div> })),
          { title: t("fin.status"), cell: () => <span className="fin-tag">{t("fin.draft")}</span> },
          { title: t("financeExpenses.amount"), numeric: true, cell: row => formatMoney(row.amount, row.currency, language) },
        ]} />}
      {(cursors.length > 1 || data.next) && <div className="fin-bar">
        <Button variant="secondary" disabled={cursors.length < 2}
          onClick={() => setCursors(current => current.slice(0, -1))}>{t("pagination.previous")}</Button>
        <Button variant="secondary" disabled={!data.next}
          onClick={() => setCursors(current => [...current, data.next ?? undefined])}>{t("pagination.next")}</Button>
      </div>}
      {editing && data.can_manage && <TransferEditor business={business} user={user} onClose={() => setEditing(false)}
        onSave={() => {
          setEditing(false);
          setCursors([undefined]);
          void queryClient.invalidateQueries({ queryKey });
        }} />}
    </>}
    </section>
  </FinanceScreen>;
}

function useTransferAccounts(business: Business, user: Id, enabled: boolean) {
  return useInfiniteQuery({
    enabled,
    queryKey: ["finance-accounts", "transfer-options", business.id, user],
    initialPageParam: undefined as FinanceAccountCursor | undefined,
    queryFn: ({ pageParam, signal }) => financeAccountsApi.list(business.id, undefined, undefined, pageParam, signal),
    getNextPageParam: page => page.next ?? undefined,
    retry: false,
    gcTime: 0,
  });
}

function TransferEditor({ business, user, onClose, onSave }: {
  business: Business;
  user: Id;
  onClose: () => void;
  onSave: () => void;
}) {
  const { t } = useI18n();
  const [source, setSource] = useState("");
  const [destination, setDestination] = useState("");
  const [fields, setFields] = useState(() => ({
    amount: "", transfer_date: dateInTimeZone(new Date(), business.timezone), reason: "",
  }));
  const attempt = useRef<{ value: string; key: string }>(null);
  const choices = useTransferAccounts(business, user, true);
  const save = useMutation({
    mutationFn: (draft: TransferDraftInput) => {
      const value = JSON.stringify(draft);
      if (attempt.current?.value !== value) attempt.current = { value, key: crypto.randomUUID() };
      return financeTransfersApi.create(business.id, draft, attempt.current.key);
    },
    onSuccess: onSave,
  });
  const accounts = choices.data?.pages.flatMap(page => page.items) ?? [];
  const sourceAccount = accounts.find(account => accountValue(account) === source);
  const destinationAccount = accounts.find(account => accountValue(account) === destination);
  const amount = fields.amount.trim().replace(",", ".");
  const canSubmit = !choices.error && Boolean(sourceAccount && destinationAccount && source !== destination
    && /^[0-9]{1,12}(\.[0-9]{1,2})?$/.test(amount) && Number(amount) > 0 && fields.transfer_date && fields.reason.trim());
  const canChoose = accounts.length > 1 || choices.hasNextPage;
  const options = (exclude: string) => [{ value: "", label: t("financeExpenses.choose") },
    ...accounts.filter(account => accountValue(account) !== exclude).map(account => ({
      value: accountValue(account),
      label: `${account.name} · ${t(`financeAccounts.${account.kind}`)} · ${account.branch_name || t("branches.all")}`,
    }))];

  const formId = useId();
  return <Modal open title={t("financeTransfers.create")} onClose={() => { if (!save.isPending) onClose(); }} fitVisualViewport footer={
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" type="button" disabled={save.isPending} onClick={onClose}>{t("common.cancel")}</Button>
        <Button type="submit" form={formId} disabled={!canSubmit} isLoading={save.isPending}>{t("common.save")}</Button>
      </div>
  }>
    <form id={formId} className="fin-editor space-y-4" onSubmit={event => {
      event.preventDefault();
      if (!canSubmit || !sourceAccount || !destinationAccount || save.isPending) return;
      save.mutate({ ...fields, amount, reason: fields.reason.trim(), source: accountReference(sourceAccount),
        destination: accountReference(destinationAccount) });
    }}>
      <fieldset className="min-w-0 space-y-3" disabled={save.isPending}>
        {choices.isPending && <LoadingState />}
        {choices.error && <ErrorState error={choices.error}
          onReadRetry={() => choices.isFetchNextPageError ? choices.fetchNextPage() : choices.refetch()}
          retrying={choices.isFetching} />}
        {choices.data && <>
          {canChoose ? <>
            <Select label={t("financeTransfers.source")} value={source} options={options(destination)}
              onChange={event => setSource(event.target.value)} />
            <Select label={t("financeTransfers.destination")} value={destination} options={options(source)}
              onChange={event => setDestination(event.target.value)} />
          </> : <p className="text-sm text-platforma-subtle">{t("financeTransfers.needAccounts")}</p>}
          {choices.hasNextPage && <Button variant="secondary" type="button" isLoading={choices.isFetchingNextPage}
            onClick={() => void choices.fetchNextPage()}>{t("financeTransfers.moreAccounts")}</Button>}
        </>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Input required label={t("financeExpenses.amount")} inputMode="decimal" maxLength={15} value={fields.amount}
            onChange={event => setFields({ ...fields, amount: event.target.value })} />
          <Input required type="date" label={t("financeTransfers.date")} value={fields.transfer_date}
            onChange={event => setFields({ ...fields, transfer_date: event.target.value })} />
        </div>
        <Textarea required label={t("financeTransfers.reason")} maxLength={300} rows={2} value={fields.reason}
          onChange={event => setFields({ ...fields, reason: event.target.value })} />
      </fieldset>
      {save.error && <ErrorState error={save.error} />}
    </form>
  </Modal>;
}
