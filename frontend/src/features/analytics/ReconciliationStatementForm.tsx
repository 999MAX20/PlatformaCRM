import { useMutation } from "@tanstack/react-query";
import { useId, useState } from "react";
import { analyticsApi } from "../../api/analytics";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { ErrorState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import type { ReconciliationStatementResult } from "../../types/analyticsWorkspace";

export function ReconciliationStatementForm({ businessId, branches, onClose, onSaved }: {
  businessId: Id;
  branches: { id: number; name: string }[];
  onClose: () => void;
  onSaved: (result: ReconciliationStatementResult) => void;
}) {
  const { t } = useI18n();
  const formatId = useId();
  const [branch, setBranch] = useState(branches.length === 1 ? String(branches[0].id) : "");
  const [file, setFile] = useState<File | null>(null);
  const upload = useMutation({
    mutationFn: (draft: { branch: string; file: File }) => analyticsApi.importReconciliationStatement(businessId, draft.branch, draft.file),
    onSuccess: onSaved,
  });
  return <Modal open title={t("financeReconciliation.importStatement")} onClose={upload.isPending ? () => {} : onClose}
    size="sm" closeOnBackdrop={false} testId="financial-reconciliation-statement">
    <form className="space-y-4" onSubmit={event => {
      event.preventDefault();
      if (!branch || !file || upload.isPending) return;
      upload.mutate({ branch, file });
    }}>
      <Select label={t("financeReconciliation.branch")} value={branch} disabled={upload.isPending}
        options={[{ value: "", label: t("financeReconciliation.selectBranch") },
          ...branches.map(item => ({ value: String(item.id), label: item.name }))]}
        onChange={event => setBranch(event.target.value)} />
      <div id={formatId} className="space-y-1 text-sm text-platforma-subtle">
        <p>{t("financeReconciliation.statementFormat")}</p>
        <code className="block break-all">reference,source_date,kind,amount,currency</code>
      </div>
      <Input label={t("financeReconciliation.statementFile")} type="file" accept=".csv,text/csv" required
        aria-describedby={formatId} disabled={upload.isPending} onChange={event => {
          setFile(event.target.files?.[0] ?? null);
          upload.reset();
        }} />
      {upload.error && <ErrorState error={upload.error} />}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" className="min-h-11" onClick={onClose} disabled={upload.isPending}>
          {t("common.cancel")}
        </Button>
        <Button type="submit" className="min-h-11" isLoading={upload.isPending} disabled={!branch || !file}>
          {t("financeReconciliation.queueStatement")}
        </Button>
      </div>
    </form>
  </Modal>;
}
