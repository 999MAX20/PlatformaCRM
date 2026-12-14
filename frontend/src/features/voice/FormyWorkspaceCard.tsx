import { FormyList } from "./FormyList";
import { Link } from "react-router";
import { formatMoney } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { exactFinanceAmounts } from "../analytics/financeAmounts";
import { formatFormyDate } from "./formyDates";
import type { FormyWorkspace } from "./formyOffice";

const moneyKeys = ["receipts", "refunds", "net_receipts"] as const;
const displayDay = (day: string) => day.split("-").reverse().join(".");

export function FormyWorkspaceCard({ result, timeZone, onOpenSource }: {
  result: FormyWorkspace; timeZone: string; onOpenSource?: () => void;
}) {
  const { t, language } = useI18n();
  const heading = t(`voice.office.${result.kind}`);
  const finance = result.finance;
  const hasData = result.rows.length > 0 || !!result.stats?.length || !!finance || !!result.kpi || !!result.profit;
  return <section className="space-y-2 text-sm" aria-label={heading} data-testid={`formy-office-${result.kind}`}>
    <h3 className="font-semibold">{heading}</h3>
    {result.period ? <p className="text-platforma-subtle">{displayDay(result.period.start)} – {displayDay(result.period.end)}</p> : null}
    {result.branchName ? <p className="break-words text-platforma-subtle">{result.branchName}</p> : null}
    {result.state ? <p>{t(result.state)}</p> : null}
    {result.kind === "teamWorkload" && result.rows.length ? <p>{t("voice.office.teamWorkloadBasis")}</p> : null}
    {result.kpi && <p>{t(`kpiPreview.${result.kpi.basis}`)}
      {result.kpi.amount !== null && ` · ${exactFinanceAmounts(language).money(result.kpi.amount)}`}</p>}
    {result.profit ? <dl className="space-y-1">
      {Object.entries(result.profit).map(([key, line]) => <div key={key} className="flex justify-between gap-3">
        <dt>{t(`profitLoss.${key}`)}</dt><dd className="text-right tabular-nums">
          {line.amount === null ? t(line.state === "unknown" ? "profitLoss.unknown" : `financeOverview.${line.state}`) : <>
            {exactFinanceAmounts(language).money(line.amount)}
            {line.state === "partial" ? <span className="block text-platforma-subtle">{t("financeOverview.partial")}</span> : null}
          </>}
        </dd>
      </div>)}
    </dl> : null}
    {!hasData && (!result.state || result.kind === "teamWorkload") ? <p role="status">{t("voice.office.empty")}</p> : null}
    {result.stats?.length ? <dl className="space-y-1">
      {result.stats.map(item => <div key={item.label} className="flex justify-between gap-3">
        <dt>{t(item.label)}</dt><dd className="tabular-nums">{item.value}</dd>
      </div>)}
    </dl> : null}
    {finance ? <>
      {finance.source ? <p className="break-words">{t("voice.list.finance")}</p> : null}
      {finance.state === "unavailable" ? <p role="status">{t("voice.office.financeUnavailable")}</p> : <>
        {finance.state === "stale" ? <p role="status">{t("voice.office.financeStale")}</p> : null}
        <dl className="space-y-1">
          {moneyKeys.map(key => <div key={key} className="flex justify-between gap-3">
            <dt>{t(`voice.office.${key}`)}</dt><dd className="tabular-nums">
              {finance[key] === null ? "—" : formatMoney(finance[key], finance.currency, language)}
            </dd>
          </div>)}
        </dl>
      </>}
    </> : null}
    {result.rows.length > 0 ? <FormyList>
      {result.rows.map(row => <li key={row.id} className="break-words py-1">
        {row.href && result.kind !== "followUpStatus" ? <Link className="underline platforma-focus-ring" to={row.href} onClick={onOpenSource}>{row.name ?? (row.label && t(row.label))}</Link>
          : row.name ?? (row.label && t(row.label))}
        {row.revision !== undefined ? ` · ${t("medical.templates.version", { revision: row.revision })}` : ""}
        {row.detail ? ` · ${t(row.detail)}` : ""}
        {row.note || row.at ? <p className="text-platforma-subtle">
          {[row.note, row.at && formatFormyDate(row.at, timeZone)].filter(Boolean).join(" · ")}
        </p> : null}
        {row.href && result.kind === "followUpStatus" ? <Link className="underline platforma-focus-ring inline-flex min-h-8 items-center"
          to={row.href} onClick={onOpenSource}>{t("clients.pageOpenAppointment")}</Link> : null}
        {row.stats?.length ? <dl className="space-y-1 text-platforma-subtle">{row.stats.map(({ label, value }) =>
          <div className="flex justify-between gap-3" key={label}><dt>{t(label)}</dt><dd className="tabular-nums">{value}</dd></div>)}</dl> : null}
      </li>)}
    </FormyList> : null}
    {result.partial ? <p>{t("voice.office.partial")}</p> : null}
    {result.path && <Link className="underline platforma-focus-ring inline-flex min-h-8 items-center" to={result.path} onClick={onOpenSource}>
      {t(result.kind === "financeBrief" ? "voice.office.openFinance" : "voice.office.openSource")}
    </Link>}
  </section>;
}
