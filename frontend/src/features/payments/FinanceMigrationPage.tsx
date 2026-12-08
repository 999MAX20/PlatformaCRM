import { useMutation } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { saveCsv } from "../../api/analyticsExports";
import { financeMigration, migrationIssues, type FinanceHistoryCheck } from "../../api/financeMigration";
import { CrmPagination } from "../../components/crm/CrmPagination";
import { usePageHeader } from "../../components/layout/PageHeaderContext";
import { Button } from "../../components/ui/Button";
import { Surface } from "../../components/ui/Card";
import { ErrorState, ForbiddenState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { useI18n } from "../../lib/i18n";
import { getPermissionScope } from "../../lib/permissions";
import type { Id } from "../../types";
import { useAuth } from "../auth/AuthProvider";
import { exactFinanceAmounts } from "../analytics/financeAmounts";

const maxBytes = 512 * 1024;
const template = "source_id,kind,source_date,currency,branch_id,account_key,amount\n";
const linkStyle = "platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4";

export default function FinanceMigrationPage() {
  const { user } = useAuth();
  const { business, error, isLoading } = useActiveBusiness();
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  if (getPermissionScope(user, business.id, "payments", "manage") !== "business") return <ForbiddenState />;
  return <MigrationWorkspace business={business.id} key={`${business.id}:${user.id}`} />;
}

function MigrationWorkspace({ business }: { business: Id }) {
  const { t } = useI18n();
  const { setPageHeader } = usePageHeader();
  const [file, setFile] = useState<File>();
  const [fileError, setFileError] = useState<"format" | "size">();
  const check = useMutation({
    gcTime: 0,
    mutationFn: async (source: File) => {
      let text;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(await source.arrayBuffer());
      } catch {
        setFileError("format");
        return null;
      }
      return { report: await financeMigration.preview(business, text), text };
    },
  });
  const download = useMutation({ gcTime: 0, mutationFn: async ({ report, text }: { report: FinanceHistoryCheck; text: string }) => {
    saveCsv(await financeMigration.export(business, text, report.revision), "financial-history-check.csv");
  } });
  const busy = check.isPending || download.isPending;
  useEffect(() => {
    setPageHeader({ title: t("financeMigration.title") });
    return () => setPageHeader(null);
  }, [setPageHeader, t]);
  return <section className="min-w-0 space-y-4">
    <h1 className="text-xl font-semibold lg:sr-only">{t("financeMigration.title")}</h1>
    <Link to="/app/finance" className={linkStyle}>{t("financeOverview.title")}</Link>
    <Surface as="section" padding="md" className="space-y-3">
      <p className="text-sm text-platforma-subtle">{t("financeMigration.scope")}</p>
      <p className="text-sm">{t("financeMigration.templateHelp")}</p>
      <Button variant="secondary" onClick={() => saveCsv(new Blob([template], { type: "text/csv;charset=utf-8" }), "finance-history-template.csv")}>
        {t("financeMigration.template")}
      </Button>
      <form className="space-y-3" onSubmit={event => {
        event.preventDefault();
        if (!file || busy || fileError) return;
        download.reset();
        check.mutate(file);
      }}>
        <label className="flex min-w-0 max-w-md flex-col gap-1 text-sm">
          {t("financeMigration.file")}
          <input className="platforma-focus-ring min-h-11 w-full min-w-0 rounded-control border border-platforma-border p-2"
            type="file" accept=".csv,text/csv" disabled={busy} onChange={event => {
              const selected = event.target.files?.[0];
              setFile(selected);
              check.reset();
              download.reset();
              if (selected && selected.size > maxBytes) setFileError("size");
              else if (selected && !/\.csv$/i.test(selected.name)) setFileError("format");
              else setFileError(undefined);
            }} />
        </label>
        {fileError && <StatusNotice tone="warning" title={t(`financeMigration.fileError.${fileError}`)} />}
        <Button type="submit" disabled={!file || !!fileError || busy} isLoading={check.isPending}>{t("financeMigration.check")}</Button>
      </form>
      {check.error && <ErrorState error={check.error} />}
    </Surface>
    {check.data && <div className="space-y-3">
      <div className="flex flex-wrap justify-end">
        <Button variant="secondary" disabled={busy} onClick={() => { if (check.data) download.mutate(check.data); }}>
          {t("financeCashflow.export")}
        </Button>
      </div>
      {download.error && <ErrorState error={download.error} />}
      <MigrationResults report={check.data.report} key={check.data.report.revision} />
    </div>}
  </section>;
}

function MigrationResults({ report }: { report: FinanceHistoryCheck }) {
  const { t, language } = useI18n();
  const { money } = exactFinanceAmounts(language);
  const [issuePage, setIssuePage] = useState(1);
  const [issuePageSize, setIssuePageSize] = useState(20);
  const [controlPage, setControlPage] = useState(1);
  const [controlPageSize, setControlPageSize] = useState(20);
  const issues = report.issues.slice((issuePage - 1) * issuePageSize, issuePage * issuePageSize);
  const controls = report.controls.slice((controlPage - 1) * controlPageSize, controlPage * controlPageSize);
  const previous = t("pagination.previous");
  const next = t("pagination.next");
  return <>
    <StatusNotice tone={report.state === "review_required" ? "warning" : "info"} title={t(`financeMigration.${report.state}`)}
      description={t("financeMigration.validCount", { valid: report.valid_rows, total: report.rows })} />
    <p className="break-all text-sm text-platforma-subtle">{t("financeMigration.fingerprint", { value: report.fingerprint })}</p>
    {!!report.controls.length && <Surface as="section" padding="md" className="space-y-3">
      <h2 className="font-semibold">{t("financeMigration.controls")}</h2>
      <ul className="divide-y divide-platforma-border">
        {controls.map(row => <li className="grid min-w-0 gap-1 py-2 sm:grid-cols-4" key={`${row.branch}:${row.account_key}`}>
          <strong className="break-words text-sm">{t("financeMigration.accountGroup", { branch: row.branch, account: row.account_key })}</strong>
          <span className="text-sm">{t("financeCashflow.receipts")} {money(row.received)}</span>
          <span className="text-sm">{t("financeCashflow.refunds")} {money(row.refunded)}</span>
          <span className="text-sm">{t("financeCashflow.net")} {money(row.net)}</span>
        </li>)}
      </ul>
      {report.controls.length > 10 && <CrmPagination compact shown={controls.length} total={report.controls.length}
        page={controlPage} pageSize={controlPageSize} onPageChange={setControlPage} onPageSizeChange={setControlPageSize}
        previousLabel={previous} nextLabel={next} />}
    </Surface>}
    {!!issues.length && <Surface as="section" padding="md" className="space-y-3">
      <h2 className="font-semibold">{t("financeMigration.issues")}</h2>
      <ul className="flex flex-wrap gap-x-4 gap-y-2">
        {migrationIssues.filter(code => report.issue_counts[code]).map(code =>
          <li className="text-sm" key={code}>{t(`financeMigration.issue.${code}`)} · {report.issue_counts[code]}</li>)}
      </ul>
      <ul className="divide-y divide-platforma-border">
        {issues.map(item => <li className="py-2 text-sm" key={`${item.row}:${item.code}`}>
          {t("financeMigration.row", { value: item.row })} · {t(`financeMigration.issue.${item.code}`)}
        </li>)}
      </ul>
      {report.issues.length > 10 && <CrmPagination compact shown={issues.length} total={report.issues.length}
        page={issuePage} pageSize={issuePageSize} onPageChange={setIssuePage} onPageSizeChange={setIssuePageSize}
        previousLabel={previous} nextLabel={next} />}
    </Surface>}
  </>;
}
