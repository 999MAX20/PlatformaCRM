import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { analyticsApi } from "../../api/analytics";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { ErrorState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import type { ReconciliationInputDraft } from "../../types/analyticsWorkspace";

export function ReconciliationInputForm({ businessId, branches, start, end, today, onClose, onSaved }: {
  businessId: Id;
  branches: { id: number; name: string }[];
  start: string;
  end: string;
  today: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const lastDate = end < today ? end : today;
  const [branch, setBranch] = useState(branches.length === 1 ? String(branches[0].id) : "");
  const [sourceDate, setSourceDate] = useState(lastDate);
  const [reference, setReference] = useState("");
  const [kind, setKind] = useState<ReconciliationInputDraft["kind"]>("receipt");
  const [amount, setAmount] = useState("");
  const save = useMutation({
    mutationFn: (draft: ReconciliationInputDraft) => analyticsApi.addReconciliationInput(businessId, draft),
    onSuccess: onSaved,
  });

  return <Modal open title={t("financeReconciliation.addInput")} onClose={save.isPending ? () => {} : onClose}
    size="sm" closeOnBackdrop={false} testId="financial-reconciliation-input">
    <form className="space-y-4" onSubmit={event => {
      event.preventDefault();
      if (!branch || save.isPending) return;
      save.mutate({ branch_id: Number(branch), source_date: sourceDate, kind,
        reference: reference.trim(), amount: amount.trim().replace(",", ".") });
    }}>
      <Select label={t("financeReconciliation.branch")} value={branch} disabled={save.isPending}
        options={[{ value: "", label: t("financeReconciliation.selectBranch") },
          ...branches.map(item => ({ value: String(item.id), label: item.name }))]}
        onChange={event => setBranch(event.target.value)} />
      <Input label={t("financeReconciliation.inputDate")} type="date" value={sourceDate} required min={start} max={lastDate}
        disabled={save.isPending} onChange={event => setSourceDate(event.target.value)} />
      <Input label={t("financeReconciliation.inputReference")} value={reference} required maxLength={80}
        disabled={save.isPending} onChange={event => setReference(event.target.value)} />
      <Select label={t("financeReconciliation.inputKind")} value={kind} disabled={save.isPending}
        options={[{ value: "receipt", label: t("financeReconciliation.receipts") },
          { value: "refund", label: t("financeReconciliation.refunds") }]}
        onChange={event => setKind(event.target.value as ReconciliationInputDraft["kind"])} />
      <Input label={t("financeReconciliation.inputAmount")} inputMode="decimal" value={amount} required
        disabled={save.isPending} onChange={event => setAmount(event.target.value)} />
      {save.error && <ErrorState error={save.error} />}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" className="min-h-11" onClick={onClose} disabled={save.isPending}>
          {t("common.cancel")}
        </Button>
        <Button type="submit" className="min-h-11" isLoading={save.isPending} disabled={!branch || start > lastDate}>
          {t("financeReconciliation.queueInput")}
        </Button>
      </div>
    </form>
  </Modal>;
}
