import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { saveReportFile } from "../../api/analyticsExports";
import { cashAccountingApi, type AccountingLedger, type CashAccountingReport } from "../../api/cashShifts";
import { Button } from "../../components/ui/Button";
import { useI18n } from "../../lib/i18n";
import type { CashflowExportFormat } from "../../types/analyticsWorkspace";

type Snapshot = CashAccountingReport | AccountingLedger;
export const reportFormats = ["csv", "xlsx", "pdf"] as const;

export function useAccountingFile() {
  const { language, t } = useI18n();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const file = useMutation({
    mutationFn: async ({ report, action }: { report: Snapshot; action: CashflowExportFormat | "print" }) => {
      const controller = new AbortController();
      request.current?.abort();
      request.current = controller;
      const name = "report" in report.filters ? `accounting-${report.filters.report}` : "cash-accounting";
      const format = action === "print" ? "pdf" : action;
      const blob = await cashAccountingApi.file(report, format, language, controller.signal);
      if (controller.signal.aborted) return;
      if (action === "print") printAccountingPdf(blob, controller.signal, t("medical.documents.print"), name);
      else saveReportFile(blob, `${name}.${format}`);
    },
    retry: false, gcTime: 0,
  });
  return { file, request };
}

export function AccountingActions({ report, file, disabled }: {
  report: Snapshot; file: ReturnType<typeof useAccountingFile>["file"]; disabled: boolean;
}) {
  const { t } = useI18n();
  return <div className="flex flex-wrap gap-2">
    {([...reportFormats, "print"] as const).map(action => {
      const label = action === "print" ? t("medical.documents.print")
        : t("financeCashflow.exportFormat", { format: action.toUpperCase() });
      return <Button key={action} variant="secondary" aria-label={label} disabled={disabled}
        isLoading={file.isPending && file.variables.action === action}
        onClick={() => file.mutate({ report, action })}>
        {action === "print" ? label : action.toUpperCase()}
      </Button>;
    })}
  </div>;
}

function printAccountingPdf(blob: Blob, signal: AbortSignal, label: string, name: string) {
  const frame = document.createElement("iframe");
  frame.title = label;
  frame.className = "fixed left-0 top-0 h-0 w-0 border-0";
  const url = URL.createObjectURL(blob);
  const dispose = () => {
    signal.removeEventListener("abort", dispose);
    frame.remove();
    URL.revokeObjectURL(url);
  };
  signal.addEventListener("abort", dispose, { once: true });
  frame.onload = () => {
    const view = frame.contentWindow;
    if (!view || signal.aborted) return;
    try {
      view.addEventListener("afterprint", dispose, { once: true });
      view.print();
    } catch {
      dispose();
      saveReportFile(blob, `${name}.pdf`);
    }
  };
  frame.src = url;
  document.body.appendChild(frame);
}
