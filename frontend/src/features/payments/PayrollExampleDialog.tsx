import { useMutation } from "@tanstack/react-query";
import { useState } from "react";

import { normalizeAppError } from "../../api/appError";
import { calculatePayrollExample, guaranteeModes, type PayrollExampleInputs } from "../../api/payrollExample";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { ErrorState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { exactFinanceAmounts } from "../analytics/financeAmounts";

const components = ["fixed_earned", "piece_earned", "kpi_earned", "supplements", "reversals"] as const;
const amounts = ["deductions", "employer_costs", "confirmed_paid"] as const;
const results = ["gross", "net", "employer_total", "confirmed_paid", "remaining"] as const;
const example = {
  fixed_basis: "gross" as PayrollExampleInputs["fixed_basis"],
  guarantee_mode: "none" as PayrollExampleInputs["guarantee_mode"],
  fixed_earned: "200000", piece_earned: "500000", kpi_earned: "100000", supplements: "0", reversals: "0",
  guarantee_amount: "", deductions: "", employer_costs: "96000", confirmed_paid: "",
};

export function PayrollExampleDialog({ business, close }: { business: Id; close: () => void }) {
  const { t, language } = useI18n();
  const { money } = exactFinanceAmounts(language);
  const [draft, setDraft] = useState(example);
  const preview = useMutation({ mutationFn: (terms: PayrollExampleInputs) => calculatePayrollExample(business, terms) });
  const errors = normalizeAppError(preview.error).fieldErrors;
  const result = preview.data;
  function change<K extends keyof typeof draft>(field: K, value: typeof draft[K]) {
    setDraft({ ...draft, [field]: value });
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
      <p className="text-sm text-platforma-subtle">{t("payrollExample.scope")}</p>
      <form className="space-y-4" onSubmit={event => {
        event.preventDefault();
        if (preview.isPending) return;
        const amount = (field: string) => field.replace(",", ".") || null;
        preview.mutate({
          fixed_basis: draft.fixed_basis, guarantee_mode: draft.guarantee_mode,
          fixed_earned: amount(draft.fixed_earned), piece_earned: amount(draft.piece_earned),
          kpi_earned: amount(draft.kpi_earned), supplements: amount(draft.supplements), reversals: amount(draft.reversals),
          guarantee_amount: draft.guarantee_mode === "none" ? null : amount(draft.guarantee_amount),
          deductions: amount(draft.deductions), employer_costs: amount(draft.employer_costs),
          confirmed_paid: amount(draft.confirmed_paid),
        });
      }}>
        <fieldset className="grid min-w-0 gap-3 sm:grid-cols-2" disabled={preview.isPending}>
          <legend className="mb-2 font-semibold">{t("payrollExample.components")}</legend>
          <Select label={t("payrollFixedTerms.basis")} value={draft.fixed_basis} options={[
            { value: "gross", label: t("payrollFixedTerms.gross") }, { value: "net", label: t("payrollFixedTerms.net") },
          ]} onChange={event => change("fixed_basis", event.target.value === "net" ? "net" : "gross")} />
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
        <Button type="submit" isLoading={preview.isPending}>{t("payablesPreview.calculate")}</Button>
      </form>
      {preview.error && Object.keys(errors).length === 0 && <ErrorState error={preview.error} />}
      {result && <dl className="grid gap-2 sm:grid-cols-2" aria-label={t("payrollExample.result")}>
        {results.map(key => <div key={key} className="rounded-control bg-surface-muted p-2">
          <dt className="text-sm text-platforma-subtle">{t(`payrollExample.result.${key}`)}</dt>
          <dd className="font-semibold">{money(result[key])}</dd>
        </div>)}
      </dl>}
    </div>
  </Modal>;
}
