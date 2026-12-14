import { useMutation } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";

import { budgetKinds, budgetScenarios, type BudgetKind, type BudgetLine, type Forecast, type ForecastTerms } from "../../api/budgetScenarios";
import { normalizeAppError } from "../../api/appError";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { ErrorState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { Textarea } from "../../components/ui/Textarea";
import { dateInTimeZone } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Business, Id } from "../../types";

type LineInput = BudgetLine & { key: string };

export function BudgetScenarioEditor({ business, branches, draft, defaultBranch, defaultKind, onClose, onSave }: {
  business: Business; branches: { id: Id; name: string }[]; draft?: Forecast;
  defaultBranch?: Id; defaultKind?: BudgetKind; onClose: () => void; onSave: (id: Id) => void;
}) {
  const { t } = useI18n();
  const today = dateInTimeZone(new Date(), business.timezone);
  const [kind, setKind] = useState(draft?.kind ?? defaultKind ?? "base");
  const [branch, setBranch] = useState(draft?.branch ?? defaultBranch);
  const [title, setTitle] = useState(draft?.title ?? "");
  const [start, setStart] = useState(draft?.starts_on ?? today);
  const [end, setEnd] = useState(draft?.ends_on ?? today);
  const [opening, setOpening] = useState(draft?.opening_estimate ?? "");
  const [assumptions, setAssumptions] = useState(draft?.assumptions ?? "");
  const [lines, setLines] = useState<LineInput[]>(() => (draft?.lines ?? []).map(line => ({ ...line, key: crypto.randomUUID() })));
  const attempt = useRef<{ payload: string; key: string }>(null);
  const save = useMutation({
    mutationFn: (terms: ForecastTerms) => {
      const payload = JSON.stringify([kind, branch, terms]);
      if (attempt.current?.payload !== payload) attempt.current = { payload, key: crypto.randomUUID() };
      return draft
        ? budgetScenarios.revise(business.id, draft.id, terms, draft.revision, attempt.current.key)
        : budgetScenarios.create(business.id, { ...terms, kind, branch }, attempt.current.key);
    },
    onSuccess: row => onSave(row.id),
  });
  const updateLine = (key: string, update: Partial<BudgetLine>) =>
    setLines(current => current.map(line => line.key === key ? { ...line, ...update } : line));
  const conflict = normalizeAppError(save.error).status === 409;
  const close = () => { if (!save.isPending) onClose(); };
  const formId = useId();
  return <Modal open title={t(draft ? "budget.newRevision" : "budget.new")} onClose={close} fitVisualViewport footer={
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" disabled={save.isPending} onClick={close}>{t("common.cancel")}</Button>
        <Button type="submit" form={formId} isLoading={save.isPending} disabled={conflict || !title.trim() || !assumptions.trim()}>
          {t("budget.save")}
        </Button>
      </div>
  }>
    <form id={formId} className="min-w-0 space-y-4" onSubmit={event => {
      event.preventDefault();
      if (save.isPending || conflict) return;
      save.mutate({
        title, starts_on: start, ends_on: end, assumptions,
        opening_estimate: opening === "" ? null : opening.replace(",", "."),
        lines: lines.map(({ day, direction, title: entryTitle, amount }) => ({
          day, direction, title: entryTitle, amount: amount.replace(",", "."),
        })),
      });
    }}>
      <fieldset className="min-w-0 space-y-3" disabled={save.isPending || conflict}>
        {!draft && <div className="grid gap-3 sm:grid-cols-2">
          <Select label={t("budget.kind")} value={kind}
            options={budgetKinds.map(value => ({ value, label: t(`budget.${value}`) }))}
            onChange={event => { const next = budgetKinds.find(value => value === event.target.value); if (next) setKind(next); }} />
          <Select label={t("branches.branch")} value={branch ?? ""}
            options={[{ value: "", label: t("budget.network") }, ...branches.map(item => ({ value: item.id, label: item.name }))]}
            onChange={event => setBranch(Number(event.target.value) || undefined)} />
        </div>}
        <Input required label={t("budget.name")} value={title} onChange={event => setTitle(event.target.value)} maxLength={120} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Input required type="date" label={t("budget.start")} value={start} onChange={event => setStart(event.target.value)} />
          <Input required type="date" label={t("budget.end")} min={start} value={end} onChange={event => setEnd(event.target.value)} />
        </div>
        <Input label={t("budget.opening")} inputMode="decimal" maxLength={16} pattern="-?[0-9]{1,12}([.,][0-9]{1,2})?"
          value={opening} onChange={event => setOpening(event.target.value)} />
        <Textarea required label={t("budget.assumptions")} value={assumptions}
          onChange={event => setAssumptions(event.target.value)} maxLength={1000} />
        {!!lines.length && <ol className="space-y-3" aria-label={t("budget.entries")}>{lines.map(line => <li
          className="min-w-0 space-y-3 rounded-control border border-platforma-border p-3" key={line.key}>
          <Input required label={t("budget.entryName")} value={line.title} maxLength={120}
            onChange={event => updateLine(line.key, { title: event.target.value })} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Input required type="date" label={t("budget.entryDate")} min={start} max={end} value={line.day}
              onChange={event => updateLine(line.key, { day: event.target.value })} />
            <Select label={t("budget.direction")} value={line.direction} options={[
              { value: "receipt", label: t("budget.receipt") }, { value: "expense", label: t("budget.expense") },
            ]} onChange={event => updateLine(line.key, { direction: event.target.value === "receipt" ? "receipt" : "expense" })} />
          </div>
          <Input required label={t("budget.amount")} inputMode="decimal" maxLength={15} pattern="[0-9]{1,12}([.,][0-9]{1,2})?"
            value={line.amount} onChange={event => updateLine(line.key, { amount: event.target.value })} />
          <Button type="button" variant="secondary" onClick={() => setLines(current => current.filter(item => item.key !== line.key))}>
            {t("budget.removeEntry")}
          </Button>
        </li>)}</ol>}
        <Button type="button" variant="secondary" disabled={lines.length >= 80} onClick={() =>
          setLines(current => [...current, { key: crypto.randomUUID(), day: start, direction: "receipt", title: "", amount: "" }])}>
          {t("budget.addEntry")}
        </Button>
      </fieldset>
      {conflict ? <StatusNotice tone="warning" title={t("budget.changed")} /> :
        save.error && <ErrorState error={save.error} />}
    </form>
  </Modal>;
}
