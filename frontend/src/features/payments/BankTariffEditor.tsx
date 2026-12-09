import { useMutation } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { bankTariffMethods, bankTariffsApi, type TariffDraft, type TariffIdentity, type TariffTerms } from "../../api/bankTariffs";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { ErrorState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";

type EditableTerms = Omit<TariffTerms, "rounding"> & { rounding: TariffTerms["rounding"] | "" };

const blankTerms: EditableTerms = {
  effective_from: "", effective_to: null, percent: "", fixed_fee: "", minimum_fee: null,
  maximum_fee: null, rounding: "", evidence: "",
};
const blankIdentity: TariffIdentity = { bank: "", agreement: "", product: "", method: "card", branch: null, installment_months: null };

export function BankTariffEditor({ business, draft, branches, onClose, onSave }: {
  business: Id;
  draft: TariffDraft | null;
  branches: { id: Id; name: string }[];
  onClose: () => void;
  onSave: () => void;
}) {
  const { t } = useI18n();
  const formId = useId();
  const [identity, setIdentity] = useState<TariffIdentity>(blankIdentity);
  const [terms, setTerms] = useState<EditableTerms>(() => draft ? {
    effective_from: draft.effective_from, effective_to: draft.effective_to, percent: draft.percent,
    fixed_fee: draft.fixed_fee, minimum_fee: draft.minimum_fee, maximum_fee: draft.maximum_fee,
    rounding: draft.rounding, evidence: draft.evidence,
  } : blankTerms);
  const attempt = useRef<{ payload: string; key: string } | null>(null);
  const saveError = useRef<HTMLDivElement>(null);
  const changeIdentity = <K extends keyof TariffIdentity,>(key: K, value: TariffIdentity[K]) =>
    setIdentity(current => ({ ...current, [key]: value }));
  const changeTerms = <K extends keyof EditableTerms,>(key: K, value: EditableTerms[K]) =>
    setTerms(current => ({ ...current, [key]: value }));
  const save = useMutation({
    mutationFn: () => {
      if (!terms.rounding) throw new Error("Select a rounding rule.");
      const selected = { ...terms, rounding: terms.rounding };
      const payload = JSON.stringify({ identity, terms: selected });
      if (attempt.current?.payload !== payload) attempt.current = { payload, key: crypto.randomUUID() };
      return draft ? bankTariffsApi.revise(business, draft, selected, attempt.current.key) :
        bankTariffsApi.create(business, identity, selected, attempt.current.key);
    },
    onSuccess: onSave,
  });
  useEffect(() => {
    if (save.error) saveError.current?.focus();
  }, [save.error]);
  const close = () => { if (!save.isPending) onClose(); };
  return <Modal open title={t(draft ? "bankTariff.newVersion" : "bankTariff.add")} onClose={close} size="lg" footer={
    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="secondary" type="button" className="min-h-11" disabled={save.isPending} onClick={close}>{t("common.cancel")}</Button>
      <Button type="submit" form={formId} className="min-h-11" isLoading={save.isPending} disabled={!terms.rounding}>{t("bankTariff.save")}</Button>
    </div>
  }>
    <form id={formId} className="min-w-0 space-y-4" onSubmit={event => { event.preventDefault(); if (!save.isPending && terms.rounding) save.mutate(); }}>
      {save.error && <div ref={saveError} tabIndex={-1}><ErrorState error={save.error} /></div>}
      {!draft && <div className="grid gap-3 sm:grid-cols-2">
        {(["bank", "agreement", "product"] as const).map(key => <Input key={key} label={t(`bankTariff.${key}`)} required maxLength={120}
          value={identity[key]} onChange={event => changeIdentity(key, event.target.value)} />)}
        <Select label={t("payments.method")} value={identity.method} options={bankTariffMethods.map(value => ({ value, label: t(`bankTariff.method.${value}`) }))}
          onChange={event => setIdentity(current => ({ ...current, method: event.target.value as TariffIdentity["method"], installment_months: null }))} />
        <Select label={t("branches.branch")} value={identity.branch ?? ""} options={[{ value: "", label: t("branches.all") }, ...branches.map(branch => ({ value: branch.id, label: branch.name }))]}
          onChange={event => changeIdentity("branch", event.target.value ? Number(event.target.value) : null)} />
        {identity.method === "installment" && <Input label={t("bankTariff.installmentMonths")} type="number" min={1} max={32767} required
          value={identity.installment_months ?? ""} onChange={event => changeIdentity("installment_months", event.target.value ? Number(event.target.value) : null)} />}
      </div>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Input label={t("bankTariff.effectiveFrom")} type="date" required value={terms.effective_from}
          onChange={event => changeTerms("effective_from", event.target.value)} />
        <Input label={t("bankTariff.effectiveTo")} type="date" min={terms.effective_from} value={terms.effective_to ?? ""}
          onChange={event => changeTerms("effective_to", event.target.value || null)} />
        <Input label={t("bankTariff.percent")} type="number" required min={0} max={100} step="0.0001" value={terms.percent}
          onChange={event => changeTerms("percent", event.target.value)} />
        <Input label={t("bankTariff.fixed_fee")} type="number" required min={0} step="0.01" value={terms.fixed_fee}
          onChange={event => changeTerms("fixed_fee", event.target.value)} />
        {(["minimum_fee", "maximum_fee"] as const).map(key => <Input key={key} label={t(`bankTariff.${key}`)} type="number" min={0} step="0.01"
          value={terms[key] ?? ""} onChange={event => changeTerms(key, event.target.value || null)} />)}
        <Select label={t("bankTariff.rounding")} value={terms.rounding} options={[{ value: "", label: t("bankTariff.selectRounding") }, ...(["half_up", "half_even"] as const).map(value => ({
          value, label: t(`bankTariff.${value}`),
        }))]} onChange={event => changeTerms("rounding", event.target.value as EditableTerms["rounding"])} />
        <Input label={t("bankTariff.evidence")} required maxLength={300} value={terms.evidence}
          onChange={event => changeTerms("evidence", event.target.value)} />
      </div>
    </form>
  </Modal>;
}
