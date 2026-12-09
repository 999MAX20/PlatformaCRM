import { useMutation } from "@tanstack/react-query";
import { useState } from "react";

import { normalizeAppError } from "../../api/appError";
import { calculatePayrollExample, guaranteeModes, type PayrollExampleInputs, type PayrollFixedBasis } from "../../api/payrollExample";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { ErrorState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { formatDate } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { exactFinanceAmounts } from "../analytics/financeAmounts";

const components = ["piece_earned", "kpi_earned", "supplements", "reversals"] as const;
const amounts = ["deductions", "employer_costs", "confirmed_paid"] as const;
const results = ["gross", "net", "employer_total", "confirmed_paid", "remaining"] as const;
const example = {
  fixed_basis: "gross" as PayrollFixedBasis,
  guarantee_mode: "none" as PayrollExampleInputs["guarantee_mode"],
  fixed_earned: "200000", piece_earned: "500000", kpi_earned: "100000", supplements: "0", reversals: "0",
  guarantee_amount: "", deductions: "", employer_costs: "96000", confirmed_paid: "",
};
const datedExample = {
  ...example,
  fixed_earned: "", piece_earned: "", kpi_earned: "", supplements: "", reversals: "", employer_costs: "",
};

export function PayrollExampleDialog({ business, member, close }: { business: Id; member: Id; close: () => void }) {
  const { t, language } = useI18n();
  const { money } = exactFinanceAmounts(language);
  const [mode, setMode] = useState<"manual" | "dated">("manual");
  const [drafts, setDrafts] = useState({ manual: example, dated: datedExample });
  const [asOf, setAsOf] = useState("");
  const draft = drafts[mode];
  const preview = useMutation({ mutationFn: (terms: PayrollExampleInputs) => calculatePayrollExample(business, terms) });
  const errors = normalizeAppError(preview.error).fieldErrors;
  const result = preview.data;
  function change<K extends keyof typeof draft>(field: K, value: typeof draft[K]) {
    setDrafts(current => ({ ...current, [mode]: { ...current[mode], [field]: value } }));
    preview.reset();
  }
  function field(key: Exclude<keyof typeof draft, "fixed_basis" | "guarantee_mode">) {
    return <Input key={key} label={t(`payrollExample.${key}`)} value={draft[key]} inputMode="decimal"
      maxLength={key === "confirmed_paid" ? 16 : 15} error={errors[key]?.[0]}
      pattern={key === "confirmed_paid" ? "-?[0-9]{1,12}([.,][0-9]{1,2})?" : "[0-9]{1,12}([.,][0-9]{1,2})?"}
      onChange={event => change(key, event.target.value)} />;
  }
  return <Modal open title={t("payrollExample.title")} size="lg" onClose={close}>
    <div className="space-y-4">
      <p className="text-sm text-platforma-subtle">{t(mode === "manual" ? "payrollExample.scope" : "payrollExample.scopeDated")}</p>
      <form className="space-y-4" onSubmit={event => {
        event.preventDefault();
        if (preview.isPending || (mode === "dated" && !asOf)) return;
        const amount = (field: string) => field.replace(",", ".") || null;
        const fixed = mode === "manual"
          ? { fixed_basis: draft.fixed_basis, fixed_earned: amount(draft.fixed_earned) }
          : { terms: { member, as_of: asOf } };
        preview.mutate({
          ...fixed, guarantee_mode: draft.guarantee_mode, piece_earned: amount(draft.piece_earned),
          kpi_earned: amount(draft.kpi_earned), supplements: amount(draft.supplements), reversals: amount(draft.reversals),
          guarantee_amount: draft.guarantee_mode === "none" ? null : amount(draft.guarantee_amount),
          deductions: amount(draft.deductions), employer_costs: amount(draft.employer_costs),
          confirmed_paid: amount(draft.confirmed_paid),
        });
      }}>
        <fieldset className="grid min-w-0 gap-3 sm:grid-cols-2" disabled={preview.isPending}>
          <legend className="mb-2 font-semibold">{t("payrollExample.components")}</legend>
          <Select label={t("payrollExample.source")} value={mode} options={[
            { value: "manual", label: t("payrollExample.sourceManual") },
            { value: "dated", label: t("payrollExample.sourceDated") },
          ]} onChange={event => {
            setMode(event.target.value === "dated" ? "dated" : "manual");
            preview.reset();
          }} />
          {mode === "manual" ? <>
            <Select label={t("payrollFixedTerms.basis")} value={draft.fixed_basis} options={[
              { value: "gross", label: t("payrollFixedTerms.gross") }, { value: "net", label: t("payrollFixedTerms.net") },
            ]} onChange={event => change("fixed_basis", event.target.value === "net" ? "net" : "gross")} />
            {field("fixed_earned")}
          </> : <Input label={t("payrollExample.asOf")} type="date" required value={asOf}
            error={errors["terms.as_of"]?.[0] ?? errors.terms?.[0]}
            onChange={event => { setAsOf(event.target.value); preview.reset(); }} />}
          {components.map(field)}
          <Select label={t("payrollExample.guarantee_mode")} value={draft.guarantee_mode}
            options={guaranteeModes.map(value => ({ value, label: t(`payrollExample.guarantee.${value}`) }))}
            onChange={event => change("guarantee_mode", event.target.value as PayrollExampleInputs["guarantee_mode"])} />
          {draft.guarantee_mode !== "none" && field("guarantee_amount")}
        </fieldset>
        <fieldset className="grid min-w-0 gap-3 sm:grid-cols-2" disabled={preview.isPending}>
          <legend className="mb-2 font-semibold">{t("payrollExample.totals")}</legend>
          {amounts.map(field)}
        </fieldset>
        <Button type="submit" isLoading={preview.isPending} disabled={mode === "dated" && !asOf}>{t("payablesPreview.calculate")}</Button>
      </form>
      {preview.error && Object.keys(errors).length === 0 && <ErrorState error={preview.error} />}
      {result?.as_of && (result.fixed_terms ? <StatusNotice title={t("payrollExample.termsRevision", {
        revision: result.fixed_terms.revision, date: formatDate(result.fixed_terms.effective_on, "UTC", language),
      })} description={`${money(result.fixed_terms.amount)} · ${t(`payrollFixedTerms.${result.fixed_terms.basis}`)}`} />
        : <StatusNotice tone="warning" title={t("payrollExample.noDatedTerms")} />)}
      {result && <dl className="grid gap-2 sm:grid-cols-2" aria-label={t("payrollExample.result")}>
        {results.map(key => <div key={key} className="rounded-control bg-surface-muted p-2">
          <dt className="text-sm text-platforma-subtle">{t(`payrollExample.result.${key}`)}</dt>
          <dd className="font-semibold">{money(result[key])}</dd>
        </div>)}
      </dl>}
    </div>
  </Modal>;
}
