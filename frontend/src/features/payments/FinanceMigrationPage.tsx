import { FinanceScreen, Records } from "../analytics/finance/FinancePanels";
import { Upload, FileCheck2 } from "lucide-react";
import { useMutation } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Link } from "react-router";
import { saveCsv } from "../../api/analyticsExports";
import { financeMigration, migrationIssues, type FinanceHistoryCheck, type HistoryComparison } from "../../api/financeMigration";
import { CrmPagination } from "../../components/crm/CrmPagination";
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
const controlsTemplate = "branch_id,account_key,rows,received,refunded\n";

type CsvInput = { file: File; error?: "format" | "size" };

function prepareFile(file: File | undefined): CsvInput | undefined {
  if (!file) return;
  if (file.size > maxBytes) return { file, error: "size" };
  if (!/\.csv$/i.test(file.name)) return { file, error: "format" };
  return { file };
}

async function decodeFile(file: File) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
  } catch {
    return null;
  }
}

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
  const [source, setSource] = useState<CsvInput>();
  const [controls, setControls] = useState<CsvInput>();
  const controlsInput = useRef<HTMLInputElement>(null);
  const check = useMutation({
    gcTime: 0,
    mutationFn: async ({ main, control }: { main: File; control?: File }) => {
      const text = await decodeFile(main);
      if (text === null) {
        setSource({ file: main, error: "format" });
        return null;
      }
      const controlText = control && await decodeFile(control);
      if (control && controlText === null) {
        setControls({ file: control, error: "format" });
        return null;
      }
      return { report: await financeMigration.preview(business, text, controlText ?? undefined), text,
        controlText: controlText ?? undefined };
    },
  });
  const download = useMutation({ gcTime: 0, mutationFn: async ({ report, text, controlText }: {
    report: FinanceHistoryCheck; text: string; controlText?: string;
  }) => {
    saveCsv(await financeMigration.export(business, text, report.revision, controlText), "financial-history-check.csv");
  } });
  const busy = check.isPending || download.isPending;
  const ready = source && !source.error && !controls?.error && !busy;
  const resetResult = () => {
    check.reset();
    download.reset();
  };
  return <FinanceScreen title={t("financeMigration.title")} busy={busy} actions={<>
      <Button variant="secondary" onClick={() => saveCsv(new Blob([template], { type: "text/csv;charset=utf-8" }), "finance-history-template.csv")}>
        {t("financeMigration.template")}
      </Button>
            <Button type="button" variant="secondary" onClick={() => saveCsv(
              new Blob([controlsTemplate], { type: "text/csv;charset=utf-8" }), "finance-history-controls.csv")}>
              {t("financeMigration.controlTemplate")}
            </Button>
  </>}>
    <div className="fin-info"><p>{t("financeMigration.scope")}</p>
      <Link className="fin-ctrl" to="/app/finance">{t("financeOverview.title")}</Link>
    </div>
    <div className="fin-pair fin-file-grid">
    <section className="fin-group fin-stack fin-pad">
      <h2 className="fin-subtitle">{t("fin.checkFiles")}</h2>
      <form className="fin-editor space-y-3" onSubmit={event => {
        event.preventDefault();
        if (!ready) return;
        download.reset();
        check.mutate({ main: source.file, control: controls?.file });
      }}>
        <label className="fin-file"><Upload size={20} aria-hidden />
          {t("financeMigration.file")}
          <span className="fin-file-action" aria-hidden>{source?.file.name || t("fin.chooseCsv")}</span>
          <input className="sr-only"
            type="file" accept=".csv,text/csv" disabled={busy} onChange={event => {
              setSource(prepareFile(event.target.files?.[0]));
              resetResult();
            }} />
        </label>
        {source?.error && <StatusNotice tone="warning" title={t(`financeMigration.fileError.${source.error}`)} />}
        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold">{t("financeMigration.controlSection")}</legend>
          <p className="text-sm text-platforma-subtle" id="finance-control-help">{t("financeMigration.controlHelp")}</p>
          <label className="fin-file"><Upload size={20} aria-hidden />
            {t("financeMigration.controlFile")}
            <span className="fin-file-action" aria-hidden>{controls?.file.name || t("fin.chooseCsv")}</span>
            <input ref={controlsInput} className="sr-only" aria-describedby="finance-control-help"
              type="file" accept=".csv,text/csv" disabled={busy} onChange={event => {
                setControls(prepareFile(event.target.files?.[0]));
                resetResult();
              }} />
          </label>
          {controls?.error && <StatusNotice tone="warning" title={t(`financeMigration.fileError.${controls.error}`)} />}
          <div className="flex flex-wrap gap-2">
            {controls && <Button type="button" variant="secondary" disabled={busy} onClick={() => {
              if (controlsInput.current) controlsInput.current.value = "";
              setControls(undefined);
              resetResult();
            }}>{t("financeMigration.removeControls")}</Button>}
          </div>
        </fieldset>
        <Button type="submit" disabled={!ready} isLoading={check.isPending}>{t("financeMigration.check")}</Button>
      </form>
      {check.error && <ErrorState error={check.error} />}
    </section>
    <section className="fin-group fin-pad fin-stack" aria-live="polite">
      <div className="fin-tools justify-between">
        <h2 className="fin-subtitle">{t("fin.fileResult")}</h2>
        {check.data && <>
        <Button variant="secondary" disabled={busy} onClick={() => { if (check.data) download.mutate(check.data); }}>
          {t("financeCashflow.export")}
        </Button>
        </>}
      </div>
      {download.error && <ErrorState error={download.error} />}
      {check.data ? <>
        <StatusNotice tone={check.data.report.state === "review_required" ? "warning" : "info"}
          title={t(`financeMigration.${check.data.report.state}`)}
          description={t("financeMigration.validCount", { valid: check.data.report.valid_rows, total: check.data.report.rows })} />
        <p className="break-all text-sm text-platforma-subtle">{t("financeMigration.fingerprint", { value: check.data.report.fingerprint })}</p>
        {!check.data.report.comparison && <MigrationResults report={check.data.report} key={check.data.report.revision} />}
      </>
        : <div className="fin-estimate"><FileCheck2 size={32} aria-hidden /><p className="fin-note">{t("financeMigration.templateHelp")}</p></div>}
    </section>
    </div>
    {check.data?.report.comparison && <MigrationResults report={check.data.report} key={check.data.report.revision} />}
  </FinanceScreen>;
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
    {report.comparison && <ComparisonResults groups={report.comparison} />}
    {!report.comparison && !!report.controls.length && <section className="fin-group">
      <div className="fin-bar"><h2>{t("financeMigration.controls")}</h2></div>
      <Records label={t("financeMigration.controls")} rows={controls} rowKey={row => row.branch + ":" + row.account_key} columns={[
        { title: t("financeExpenses.account"), cell: row => t("financeMigration.accountGroup", { branch: row.branch, account: row.account_key }) },
        { title: t("financeCashflow.receipts"), numeric: true, cell: row => money(row.received) },
        { title: t("financeCashflow.refunds"), numeric: true, cell: row => money(row.refunded) },
        { title: t("financeCashflow.net"), numeric: true, cell: row => money(row.net) },
      ]} />
      {report.controls.length > 10 && <CrmPagination compact shown={controls.length} total={report.controls.length}
        page={controlPage} pageSize={controlPageSize} onPageChange={setControlPage} onPageSizeChange={setControlPageSize}
        previousLabel={previous} nextLabel={next} />}
    </section>}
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

function ComparisonResults({ groups }: { groups: HistoryComparison[] }) {
  const { t, language } = useI18n();
  const { money, number } = exactFinanceAmounts(language);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const visible = groups.slice((page - 1) * pageSize, page * pageSize);
  const differences = groups.filter(row => row.state !== "matched").length;
  return <Surface as="section" padding="md" className="space-y-3">
    <h2 className="font-semibold">{t("financeMigration.comparison")}</h2>
    <p className="text-sm text-platforma-subtle">{groups.length
      ? t("financeMigration.groupCount", { total: groups.length, different: differences })
      : t("financeMigration.noGroups")}</p>
    <ul className="divide-y divide-platforma-border">
      {visible.map(row => <li key={`${row.branch}:${row.account_key}`} className="space-y-2 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong className="break-all text-sm">{t("financeMigration.accountGroup", { branch: row.branch, account: row.account_key })}</strong>
          <span className="text-sm">{t(`financeMigration.comparisonState.${row.state}`)}</span>
        </div>
        <dl className="grid grid-cols-2 gap-2 text-sm">
          <div>
            <dt className="font-semibold">{t("financeMigration.calculated")}</dt>
            <dd>{row.calculated ? <>
              <p>{t("financeMigration.lineCount", { value: number.format(row.calculated.rows) })}</p>
              <p>{t("financeCashflow.receipts")} {money(row.calculated.received)}</p>
              <p>{t("financeCashflow.refunds")} {money(row.calculated.refunded)}</p>
              <p>{t("financeCashflow.net")} {money(row.calculated.net)}</p>
            </> : "—"}</dd>
          </div>
          <div>
            <dt className="font-semibold">{t("financeMigration.expected")}</dt>
            <dd>{row.expected ? <>
              <p>{t("financeMigration.lineCount", { value: number.format(row.expected.rows) })}</p>
              <p>{t("financeCashflow.receipts")} {money(row.expected.received)}</p>
              <p>{t("financeCashflow.refunds")} {money(row.expected.refunded)}</p>
            </> : "—"}</dd>
          </div>
        </dl>
      </li>)}
    </ul>
    {groups.length > 10 && <CrmPagination compact shown={visible.length} total={groups.length}
      page={page} pageSize={pageSize} onPageChange={setPage} onPageSizeChange={setPageSize}
      previousLabel={t("pagination.previous")} nextLabel={t("pagination.next")} />}
  </Surface>;
}
