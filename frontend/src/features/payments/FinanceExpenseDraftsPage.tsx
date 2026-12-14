import { FinanceScreen, FinanceSearch, Records } from "../analytics/finance/FinancePanels";
import { FinanceBranch } from "../analytics/finance/FinanceControls";
import { useFinanceAccess } from "../analytics/finance/FinanceWorkspace";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { financeExpenseDraftsApi, type ExpenseDraftInput } from "../../api/financeExpenseDrafts";
import { Button } from "../../components/ui/Button";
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
  const { cash } = useFinanceAccess(business);
  const [search, setSearch] = useState("");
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
  const rows = data?.items.filter(row => [row.title, row.category, row.account, row.evidence, row.branch]
    .join(" ").toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())) ?? [];
  return <FinanceScreen title={t("fin.expenses")} busy={report.isFetching} actions={<>
      {expense > 0 && <Link to="/app/finance/expenses/drafts" className="fin-ctrl">{t("common.all")}</Link>}
      {data?.can_manage && !!data.branches.length && <Button onClick={() => setEditing(true)}>{t("financeExpenses.create")}</Button>}
  </>}>
    <div className="fin-info"><p>{t("financeExpenses.scope")}</p>
      {cash && <Link className="fin-ctrl" to={"/app/finance/shifts" + (branch ? "?branch_id=" + branch : "")}>{t("cashShifts.title")}</Link>}</div>
    <section className="fin-group">
      <div className="fin-bar"><h2>{t("fin.expenseList")}</h2>
        <div className="fin-tools"><FinanceSearch label={t("fin.pageFind")} value={search} onChange={setSearch} />
          <FinanceBranch branches={data?.branches ?? []} value={branch?.toString()}
            onApply={value => { setBranch(Number(value) || undefined); setCursors([undefined]); }} />
        </div>
      </div>
    {report.isPending && <LoadingState />}
    {report.error && <ErrorState error={report.error} onReadRetry={() => report.refetch()} retrying={report.isFetching} />}
    {data && <>
      {!rows.length ? <EmptyState title={t(search.trim() ? "common.noResults" : "financeExpenses.empty")} /> :
        <Records label={t("fin.expenseList")} rows={rows} rowKey={row => row.id} columns={[
          { title: t("financeExpenses.description"), cell: row => <div><h3 className="font-semibold">{row.title}</h3>
            <p className="fin-caption-line">{formatDate(row.source_date, "UTC", language)} · {row.branch}</p>
            {row.evidence && <p className="fin-note">{row.evidence}</p>}</div> },
          { title: t("financeExpenses.account"), cell: row => <div>{row.account}<p className="fin-caption-line">{t(`financeAccounts.${row.account_kind}`)}</p></div> },
          { title: t("financeExpenses.category"), cell: row => row.category },
          { title: t("fin.status"), cell: row => <span className="fin-tag">{t(`financeExpenses.state.${row.state}`)}</span> },
          { title: t("financeExpenses.amount"), numeric: true, cell: row => formatMoney(row.amount, row.currency, language) },
        ]} />}
      {(cursors.length > 1 || data.next) && <div className="fin-bar">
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
    </section>
  </FinanceScreen>;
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
  const formId = useId();
  return <Modal open title={t("financeExpenses.create")} onClose={close} fitVisualViewport footer={
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" disabled={busy} onClick={close}>{t("common.cancel")}</Button>
        <Button type="submit" form={formId} isLoading={save.isPending} disabled={!ready || busy || newCategory !== null}>{t("financeExpenses.save")}</Button>
      </div>
  }>
    <form id={formId} className="fin-editor space-y-3" onSubmit={event => {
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
    </form>
  </Modal>;
}
