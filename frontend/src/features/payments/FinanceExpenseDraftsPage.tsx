import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { financeExpenseDraftsApi, type ExpenseDraftInput } from "../../api/financeExpenseDrafts";
import { usePageHeader } from "../../components/layout/PageHeaderContext";
import { Button } from "../../components/ui/Button";
import { Surface } from "../../components/ui/Card";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { dateInTimeZone, formatDate, formatMoney } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Business, Id } from "../../types";
import { useAuth } from "../auth/AuthProvider";

type Branch = { id: Id; name: string };
const linkStyle = "platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4";

export default function FinanceExpenseDraftsPage() {
  const { business, isLoading, error } = useActiveBusiness();
  const { user } = useAuth();
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  return <ExpenseWorkspace key={`${business.id}:${user.id}`} business={business} user={user.id} />;
}

function ExpenseWorkspace({ business, user }: { business: Business; user: Id }) {
  const { t, language } = useI18n();
  const { setPageHeader } = usePageHeader();
  const [branch, setBranch] = useState<Id>();
  const [params] = useSearchParams();
  const expense = Number(params.get("expense"));
  const [cursors, setCursors] = useState<(Id | undefined)[]>([undefined]);
  const [editing, setEditing] = useState(false);
  const before = cursors.at(-1);
  const queryClient = useQueryClient();
  const report = useQuery({
    queryKey: ["finance-expense-drafts", business.id, user, branch, before, expense],
    queryFn: ({ signal }) => financeExpenseDraftsApi.list(business.id, branch, before, signal, expense || undefined),
    retry: false, gcTime: 0,
  });
  const data = report.error ? undefined : report.data;
  useEffect(() => {
    setPageHeader({ title: t("financeExpenses.title") });
    return () => setPageHeader(null);
  }, [setPageHeader, t]);
  return <section className="min-w-0 space-y-4">
    <h1 className="text-xl font-semibold lg:sr-only">{t("financeExpenses.title")}</h1>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <Link to="/app/finance/accounts" className={linkStyle}>{t("financeAccounts.title")}</Link>
      {expense > 0 && <Link to="/app/finance/expenses/drafts" className={linkStyle}>{t("common.all")}</Link>}
      {data?.can_manage && !!data.branches.length && <Button onClick={() => setEditing(true)}>{t("financeExpenses.create")}</Button>}
    </div>
    <p className="text-sm text-platforma-subtle">{t("financeExpenses.scope")}</p>
    {data && <div className="max-w-md"><Select label={t("branches.branch")} value={branch ?? ""}
      options={[{ value: "", label: t("branches.all") }, ...data.branches.map(row => ({ value: row.id, label: row.name }))]}
      onChange={event => { setBranch(Number(event.target.value) || undefined); setCursors([undefined]); }} /></div>}
    {report.isPending && <LoadingState />}
    {report.error && <ErrorState error={report.error} onReadRetry={() => report.refetch()} retrying={report.isFetching} />}
    {data && <>
      {data.items.length === 0 ? <EmptyState title={t("financeExpenses.empty")} /> :
        <ul className="space-y-3">{data.items.map(draft => <li key={draft.id}>
          <Surface padding="md" className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
            <div className="min-w-0 break-words">
              <h2 className="font-semibold">{draft.title}</h2>
              <p className="text-sm text-platforma-subtle">{formatDate(draft.source_date, "UTC", language)} · {draft.branch} · {draft.category}</p>
              <p className="text-sm">{t(`financeAccounts.${draft.account_kind}`)} · {draft.account}</p>
              <p className="text-sm text-platforma-subtle">{draft.evidence}</p>
              <p className="text-sm">{t(`financeExpenses.state.${draft.state}`)}</p>
            </div>
            <p className="font-semibold tabular-nums">{formatMoney(draft.amount, draft.currency, language)}</p>
          </Surface>
        </li>)}</ul>}
      {(cursors.length > 1 || data.next) && <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={cursors.length < 2} onClick={() => setCursors(current => current.slice(0, -1))}>{t("pagination.previous")}</Button>
        <Button variant="secondary" disabled={!data.next} onClick={() => setCursors(current => [...current, data.next ?? undefined])}>{t("pagination.next")}</Button>
      </div>}
      {editing && data.can_manage && <ExpenseEditor business={business} user={user} branches={data.branches} initialBranch={branch}
        onClose={() => setEditing(false)} onSave={savedBranch => {
          setEditing(false);
          setBranch(savedBranch);
          setCursors([undefined]);
          void queryClient.invalidateQueries({ queryKey: ["finance-expense-drafts", business.id, user] });
        }} />}
    </>}
  </section>;
}

function ExpenseEditor({ business, user, branches, initialBranch, onClose, onSave }: {
  business: Business; user: Id; branches: Branch[]; initialBranch?: Id;
  onClose: () => void; onSave: (branch: Id) => void;
}) {
  const { t } = useI18n();
  const client = useQueryClient();
  const [branch, setBranch] = useState(initialBranch ?? (branches.length === 1 ? branches[0].id : 0));
  const [source, setSource] = useState("");
  const [category, setCategory] = useState<Id>();
  const [newCategory, setNewCategory] = useState<string | null>(null);
  const [fields, setFields] = useState({ title: "", amount: "", source_date: "", evidence: "" });
  const sourceAttempt = useRef<{ payload: string; key: string }>(null);
  const categoryAttempt = useRef<{ payload: string; key: string }>(null);
  const optionsKey = ["finance-expense-draft-options", business.id, user, branch] as const;
  const choices = useQuery({
    queryKey: optionsKey, queryFn: ({ signal }) => financeExpenseDraftsApi.options(business.id, branch, signal),
    enabled: Boolean(branch), retry: false, gcTime: 0,
  });
  const options = choices.error ? undefined : choices.data;
  const saveCategory = useMutation({
    mutationFn: (name: string) => {
      if (categoryAttempt.current?.payload !== name) categoryAttempt.current = { payload: name, key: crypto.randomUUID() };
      return financeExpenseDraftsApi.category(business.id, name, categoryAttempt.current.key);
    },
    onSuccess: row => {
      client.setQueryData<typeof options>(optionsKey, current => current && {
        ...current, categories: [...current.categories, row],
      });
      setCategory(row.id);
      setNewCategory(null);
      void client.invalidateQueries({ queryKey: ["finance-expense-draft-options", business.id, user] });
    },
  });
  const save = useMutation({
    mutationFn: (draft: ExpenseDraftInput) => {
      const payload = JSON.stringify(draft);
      if (sourceAttempt.current?.payload !== payload) sourceAttempt.current = { payload, key: crypto.randomUUID() };
      return financeExpenseDraftsApi.create(business.id, draft, sourceAttempt.current.key);
    },
    onSuccess: (_, draft) => onSave(draft.branch),
  });
  const selectableSources = [
    ...(options?.cash ?? []).map(row => ({ value: `cash:${row.id}`, label: `${t("financeAccounts.cash")} · ${row.name}` })),
    ...(options?.accounts ?? []).map(row => ({ value: `account:${row.id}`, label: `${t(`financeAccounts.${row.kind}`)} · ${row.name}` })),
  ];
  const ready = Boolean(branch && category && options?.categories.some(row => row.id === category)
    && selectableSources.some(row => row.value === source));
  const busy = save.isPending || saveCategory.isPending;
  const close = () => { if (!busy) onClose(); };
  const blank = { value: "", label: t("financeExpenses.choose") };
  return <Modal open title={t("financeExpenses.create")} onClose={close}>
    <form className="space-y-3" onSubmit={event => {
      event.preventDefault();
      if (!ready || !category || busy || newCategory !== null) return;
      const [type, id] = source.split(":");
      const account = type === "cash" ? { cash: Number(id) } : { account: Number(id) };
      save.mutate({ branch, category, ...account, ...fields, amount: fields.amount.replace(",", ".") });
    }}>
      <fieldset className="space-y-3" disabled={busy}>
        <Select label={t("branches.branch")} value={branch || ""} options={[blank, ...branches.map(row => ({ value: row.id, label: row.name }))]}
          onChange={event => { setBranch(Number(event.target.value)); setSource(""); setCategory(undefined); setNewCategory(null); }} />
        {branch > 0 && choices.isPending && <LoadingState />}
        {choices.error && <ErrorState error={choices.error} onReadRetry={() => choices.refetch()} />}
        {options && <>
          <Select label={t("financeExpenses.account")} value={source} options={[blank, ...selectableSources]}
            onChange={event => setSource(event.target.value)} />
          {!selectableSources.length && <p className="text-sm text-platforma-subtle">{t("financeExpenses.noAccounts")}</p>}
          <Select label={t("financeExpenses.category")} value={category ?? ""}
            options={[blank, ...options.categories.map(row => ({ value: row.id, label: row.name }))]}
            onChange={event => setCategory(Number(event.target.value) || undefined)} />
          {newCategory === null ? <Button type="button" variant="secondary" onClick={() => {
            saveCategory.reset();
            setNewCategory("");
          }}>{t("financeExpenses.addCategory")}</Button> : <div className="space-y-2">
            <Input label={t("financeExpenses.categoryName")} maxLength={120} value={newCategory}
              onChange={event => setNewCategory(event.target.value)} />
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="secondary" disabled={!newCategory.trim() || busy}
                onClick={() => saveCategory.mutate(newCategory.trim())}>{t("financeExpenses.saveCategory")}</Button>
              <Button type="button" variant="secondary" onClick={() => setNewCategory(null)}>{t("common.cancel")}</Button>
            </div>
            {saveCategory.error && <ErrorState error={saveCategory.error} />}
          </div>}
        </>}
        <Input required label={t("financeExpenses.description")} maxLength={160} value={fields.title}
          onChange={event => setFields({ ...fields, title: event.target.value })} />
        <Input required label={t("financeExpenses.amount")} inputMode="decimal" maxLength={15} pattern="[0-9]{1,12}([.,][0-9]{1,2})?"
          value={fields.amount} onChange={event => setFields({ ...fields, amount: event.target.value })} />
        <Input required label={t("financeExpenses.date")} type="date" max={dateInTimeZone(new Date(), business.timezone)}
          value={fields.source_date} onChange={event => setFields({ ...fields, source_date: event.target.value })} />
        <Input required label={t("financeExpenses.evidence")} maxLength={300} value={fields.evidence}
          onChange={event => setFields({ ...fields, evidence: event.target.value })} />
      </fieldset>
      {save.error && <ErrorState error={save.error} />}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" disabled={busy} onClick={close}>{t("common.cancel")}</Button>
        <Button type="submit" isLoading={save.isPending} disabled={!ready || busy || newCategory !== null}>{t("financeExpenses.save")}</Button>
      </div>
    </form>
  </Modal>;
}
