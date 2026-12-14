import { FinanceScreen } from "../analytics/finance/FinancePanels";
import { Calculator } from "lucide-react";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { normalizeAppError } from "../../api/appError";
import { payablesPreviewApi, type PayablesInputs } from "../../api/payablesPreview";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { exactFinanceAmounts } from "../analytics/financeAmounts";
import { useAuth } from "../auth/AuthProvider";

const quantities = ["ordered_quantity", "received_quantity", "requested_quantity"] as const;
const amounts = ["contract_amount", "accepted_amount", "paid_amount", "applied_amount"] as const;
const remaining = ["pending_quantity", "unrequested_quantity"] as const;
const exposure = ["unapplied_advance", "payable_amount"] as const;
const initial = {
  ordered_quantity: "", received_quantity: "", requested_quantity: "",
  contract_amount: "", accepted_amount: "", paid_amount: "", applied_amount: "",
};

export default function PayablesPreviewPage() {
  const { business, isLoading, error } = useActiveBusiness();
  const { user } = useAuth();
  const { t } = useI18n();
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  return <FinanceScreen title={t("fin.supply")} actions={<span className="fin-tag">{t("fin.preview")}</span>}>
    <PayablesForm business={business.id} key={`${business.id}:${user.id}`} />
  </FinanceScreen>;
}

function PayablesForm({ business }: { business: Id }) {
  const { t, language } = useI18n();
  const { decimal, money } = exactFinanceAmounts(language);
  const [draft, setDraft] = useState(initial);
  const calculation = useMutation({ mutationFn: (facts: PayablesInputs) => payablesPreviewApi.calculate(business, facts) });
  const download = useMutation({ mutationFn: (facts: PayablesInputs) => payablesPreviewApi.download(business, facts) });
  const pending = calculation.isPending || download.isPending;
  const fieldErrors = normalizeAppError(calculation.error).fieldErrors;
  const result = calculation.data;

  function field(name: keyof typeof initial, money: boolean) {
    return <Input key={name} label={t(`payablesPreview.${name}`)} value={draft[name]}
      inputMode="decimal" maxLength={15} required={name === "ordered_quantity"}
      pattern={money ? "[0-9]{1,12}([.,][0-9]{1,2})?" : "[0-9]{1,9}([.,][0-9]{1,3})?"}
      disabled={pending} error={fieldErrors[name]?.[0]}
      onChange={event => {
        setDraft({ ...draft, [name]: event.target.value });
        calculation.reset();
        download.reset();
      }} />;
  }

  return <div className="fin-pair items-start">
    <section className="fin-group fin-pad fin-stack">
      <h2 className="fin-subtitle">{t("fin.contractTerms")}</h2>
      <form className="fin-editor space-y-4" onSubmit={event => {
        event.preventDefault();
        if (pending) return;
        const number = (value: string) => value.replace(",", ".");
        const optional = (value: string) => number(value) || null;
        calculation.mutate({
          ordered_quantity: number(draft.ordered_quantity),
          received_quantity: optional(draft.received_quantity), requested_quantity: optional(draft.requested_quantity),
          contract_amount: optional(draft.contract_amount), accepted_amount: optional(draft.accepted_amount),
          paid_amount: optional(draft.paid_amount), applied_amount: optional(draft.applied_amount),
        });
      }}>
        <fieldset className="grid min-w-0 gap-3 sm:grid-cols-3">
          <legend className="mb-3 font-semibold">{t("payablesPreview.delivery")}</legend>
          {quantities.map(name => field(name, false))}
        </fieldset>
        <fieldset className="grid min-w-0 gap-3 sm:grid-cols-2">
          <legend className="mb-3 font-semibold">{t("payablesPreview.settlement")}</legend>
          {amounts.map(name => field(name, true))}
        </fieldset>
        <div className="fin-tools">
        <Button type="submit" disabled={pending} isLoading={calculation.isPending}>
          {t("payablesPreview.calculate")}
        </Button>
          <Button type="button" variant="ghost" disabled={pending} onClick={() => {
            setDraft(initial); calculation.reset(); download.reset();
          }}>{t("common.reset")}</Button>
        </div>
      </form>
      {calculation.error && Object.keys(fieldErrors).length === 0 && <ErrorState error={calculation.error} />}
    </section>
    <section className="fin-group fin-pad fin-stack" aria-live="polite">
      {!result ? <div className="fin-stack">
        <h2 className="fin-subtitle">{t("payablesPreview.result")}</h2>
        <div className="fin-estimate"><Calculator size={32} aria-hidden /><strong>{t("fin.preview")}</strong>
          <p className="fin-note">{t("payablesPreview.scope")}</p></div>
      </div> : <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-semibold">{t("payablesPreview.result")}</h2>
        <Button variant="secondary" isLoading={download.isPending} onClick={() => {
          if (calculation.variables) download.mutate(calculation.variables);
        }}>{t("analyticsWorkspace.download")}</Button>
      </div>
      <dl className="grid gap-3 sm:grid-cols-2">
        {remaining.map(name => <div key={name}>
          <dt className="text-sm text-platforma-subtle">{t(`payablesPreview.${name}`)}</dt>
          <dd className="font-semibold">{result[name] === null ? t("payablesPreview.unknown") : decimal(result[name])}</dd>
        </div>)}
        <div>
          <dt className="text-sm text-platforma-subtle">{t("payablesPreview.fulfilled_percent")}</dt>
          <dd className="font-semibold">{result.fulfilled_percent == null
            ? t("payablesPreview.unknown") : `${decimal(result.fulfilled_percent)} %`}</dd>
        </div>
        {exposure.map(name => <div key={name}>
          <dt className="text-sm text-platforma-subtle">{t(`payablesPreview.${name}`)}</dt>
          <dd className="font-semibold">{result[name] === null ? t("payablesPreview.unknown") : money(result[name])}</dd>
        </div>)}
      </dl>
      {download.error && <ErrorState error={download.error} />}
      <p className="fin-note">{t("payablesPreview.scope")}</p></>}
    </section>
  </div>;
}
