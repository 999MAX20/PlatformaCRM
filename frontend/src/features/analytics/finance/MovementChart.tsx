import { BarChart3 } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";

import { useI18n } from "../../../lib/i18n";
import type { CashflowGroup, CashflowTotals } from "../../../types/analyticsWorkspace";
import { exactFinanceAmounts } from "../financeAmounts";
import { financeDateFormat, financeRoutes, outflow, periodForGroup, periodLabel, type Scope } from "./financeModel";

type Bucket = CashflowTotals & { date: string };
type Props = { data: Bucket[]; group: CashflowGroup; scope: Scope };

// Use a monotone curve between observations, so peaks cannot exceed an actual amount.
function trace(points: [number, number][]) {
  const slope = (i: number) => points[i + 1][1] - points[i][1];
  const tangent = points.map((_, i) => {
    if (i === 0 || i === points.length - 1) return 0;
    const a = slope(i - 1);
    const b = slope(i);
    return a * b > 0 ? 2 * a * b / (a + b) : 0;
  });
  return points.map(([x, y], i) => {
    if (!i) return `M ${x} ${y}`;
    const [px, py] = points[i - 1];
    const third = (x - px) / 3;
    return `C ${px + third} ${py + tangent[i - 1] / 3}, ${x - third} ${y - tangent[i] / 3}, ${x} ${y}`;
  }).join(" ");
}

// Draw zero intervals only inside a completed, bounded report. No inferred activity on empty reports.
function buckets(data: Bucket[], group: CashflowGroup, scope: Scope) {
  if (!data.length) return [];
  const recorded = new Map(data.map(row => [row.date, row]));
  const day = new Date(scope.start + "T12:00:00Z");
  if (group === "week") day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
  if (group === "month") day.setUTCDate(1);
  const result: Bucket[] = [];
  const last = new Date(scope.end + "T12:00:00Z");
  while (day <= last) {
    if (result.length >= 370) return data;
    const date = day.toISOString().slice(0, 10);
    result.push(recorded.get(date) ?? { date, receipts: "0", refunds: "0", net: "0", opening: null, closing: null });
    if (group === "month") day.setUTCMonth(day.getUTCMonth() + 1);
    else day.setUTCDate(day.getUTCDate() + (group === "week" ? 7 : 1));
  }
  return result;
}

export function MovementChart({ data, scope, group }: Props) {
  const { t, language } = useI18n();
  const { money } = exactFinanceAmounts(language);
  const ref = useRef<HTMLDivElement>(null);
  const [width, resize] = useState(500);
  const [point, setPoint] = useState<number>();
  const id = useId().replace(/:/g, "");
  useLayoutEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver(([entry]) => resize(Math.max(180, entry.contentRect.width)));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  const values = buckets(data, group, scope);
  if (!values.length) return <div className="fin-empty-chart" ref={ref}>
    <BarChart3 size={30} aria-hidden /><b>{t("fin.noMovement")}</b>
    <Link className="fin-jump" to={financeRoutes(scope).cashflow}>{t("fin.seeFlow")} <span aria-hidden>→</span></Link>
  </div>;

  // Only the SVG coordinates are floating point. Labels and tooltip amounts use decimal strings.
  const spentLabel = t(data.some(item => item.expenses !== undefined) ? "fin.outflow" : "financeCashflow.refunds");
  const points = values.map(row => ({ ...row, spent: outflow(row) }));
  const height = 181;
  const left = width < 390 ? 55 : 67;
  const span = width - left - 20;
  const max = points.reduce((n, row) => Math.max(n, Number(row.receipts), Number(row.spent)), 1);
  const unit = 10 ** Math.floor(Math.log10(max / 4));
  const ceiling = Math.ceil(max / 4 / unit) * unit * 4;
  const x = (i: number) => left + span * (points.length === 1 ? .5 : i / (points.length - 1));
  const y = (amount: string) => 12 + (1 - Number(amount) / ceiling) * (height - 12);
  const line = (key: "receipts" | "spent") => trace(points.map((row, i) => [x(i), y(row[key])]));
  const curves = { receipts: line("receipts"), spent: line("spent") };
  const axis = new Intl.NumberFormat(language, { notation: "compact", maximumFractionDigits: 1 });
  const date = financeDateFormat(language, group === "month" ? "month" : "day");
  const step = Math.max(1, Math.ceil((points.length - 1) / Math.max(1, Math.floor(span / 76))));
  const active = points[point ?? -1];
  const selected = active && periodForGroup(active.date, group, scope);
  const fmt = financeDateFormat(language);
  const label = (scope: Scope) => periodLabel(fmt, scope);
  return <div className="fin-chart" ref={ref}>
    <div className="fin-legend"><span>{t("financeCashflow.receipts")}</span><span>{spentLabel}</span></div>
    <div className="fin-plot" onMouseLeave={() => setPoint(undefined)}>
      <svg viewBox={`0 0 ${width} 211`} preserveAspectRatio="none" width="100%" height="211" aria-hidden>
        <defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--fin-green)" stopOpacity=".16" />
          <stop offset="100%" stopColor="var(--fin-green)" stopOpacity="0" />
        </linearGradient></defs>
        {[0, 1, 2, 3, 4].map(i => <g key={i} transform={`translate(0 ${12 + i * (height - 12) / 4})`}>
          <text x={left - 9} y="4" textAnchor="end">{axis.format(ceiling * (4 - i) / 4)}</text>
          <line x1={left} x2={width - 10} stroke="var(--fin-rule)" strokeDasharray="4 4" />
        </g>)}
        <path fill={`url(#${id})`} d={`${curves.receipts} L ${x(points.length - 1)} ${height} L ${x(0)} ${height} Z`} />
        {(["receipts", "spent"] as const).map(key => <g key={key} color={key === "receipts" ? "var(--fin-green)" : "var(--fin-gold)"}>
          <path fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round" d={curves[key]} />
          {points.map((row, i) => (points.length <= span / 12 || point === i) &&
            <circle key={row.date} cx={x(i)} cy={y(row[key])} r={point === i ? 5 : 3.3} stroke="var(--fin-card)" strokeWidth="1.6" fill="currentColor" />)}
        </g>)}
        {points.map((row, i) => ((i % step === 0 && points.length - 1 - i >= step * .65) || i === points.length - 1) &&
          <text key={row.date} x={x(i)} y={205} textAnchor={i === points.length - 1 && i > 0 ? "end" : "middle"}>
            {date.format(new Date(row.date < scope.start ? scope.start : row.date))}
          </text>)}
      </svg>
      {points.map((row, i) => {
        const period = periodForGroup(row.date, group, scope);
        const hit = points.length === 1 ? span : span / (points.length - 1);
        const boundary = i === 0 ? left - 10 : x(i) - hit / 2;
        return <Link key={row.date} className="fin-hit" to={financeRoutes(period).cashflow}
          tabIndex={i === (point ?? 0) ? 0 : -1}
          aria-label={`${label(period)}, ${t("financeCashflow.receipts")} ${money(row.receipts)}, ${spentLabel} ${money(row.spent)}, ${t("financeCashflow.net")} ${money(row.net)}`}
          style={{ left: boundary, width: (i === points.length - 1 ? width - 2 : x(i) + hit / 2) - boundary }}
          onFocus={() => setPoint(i)} onMouseEnter={() => setPoint(i)} onBlur={() => setPoint(undefined)}
          onKeyDown={event => {
            if (event.key === "Escape") { setPoint(undefined); return; }
            if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
            event.preventDefault();
            const target = event.key === "ArrowRight" ? event.currentTarget.nextElementSibling : event.currentTarget.previousElementSibling;
            if (target instanceof HTMLAnchorElement) target.focus();
          }} />;
      })}
      {selected && active && <div className="fin-tooltip" aria-hidden
        style={{ left: Math.min(Math.max(0, x(point!) - 108), Math.max(0, width - 224)) }}>
        <b>{label(selected)}</b><span>{t("financeCashflow.receipts")} {money(active.receipts)}</span>
        <span>{spentLabel} {money(active.spent)}</span>
        <b>{t("financeCashflow.net")} {money(active.net)}</b>
      </div>}
    </div>
  </div>;
}
