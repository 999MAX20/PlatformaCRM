import type { ReactNode } from "react";
import { Card, CardHeader } from "../../components/ui/Card";
import { useI18n } from "../../lib/i18n";

export function MetricsTable({ title, firstColumn, columns, rows, actions, empty, testId }: {
  title: string;
  firstColumn: string;
  columns: readonly { key: string; label: string }[];
  rows: { key: string | number; label: string; cells: ReactNode[] }[];
  actions?: ReactNode;
  empty?: ReactNode;
  testId: string;
}) {
  const { t } = useI18n();
  return <Card className="min-w-0" data-testid={testId}>
    <CardHeader className="flex min-w-0 flex-wrap items-center justify-between gap-2">
      <h2 className="min-w-0 font-semibold text-platforma-ink">{title}</h2>
      {actions}
    </CardHeader>
    {rows.length ? (
      <table role="table" className="block w-full text-left text-sm tabular-nums sm:table">
        <caption className="sr-only">{title}</caption>
        <thead role="rowgroup" className="bg-surface-muted text-xs text-platforma-subtle max-sm:sr-only">
          <tr role="row">
            <th scope="col" role="columnheader" className="px-4 py-2.5 font-semibold">{firstColumn}</th>
            {columns.map(column => <th key={column.key} scope="col" role="columnheader" className="px-4 py-2.5 text-right font-semibold">{column.label}</th>)}
          </tr>
        </thead>
        <tbody role="rowgroup" className="divide-y divide-platforma-border max-sm:block">
          {rows.map(row => (
            <tr key={row.key} role="row" className={`hover:bg-surface-hover max-sm:grid max-sm:gap-2 max-sm:px-4 max-sm:py-3 ${columns.length === 3 ? "max-sm:grid-cols-3" : "max-sm:grid-cols-2"}`}>
              <th scope="row" role="rowheader" className="min-w-0 break-words text-left align-top font-semibold text-platforma-ink max-sm:col-span-full sm:w-1/3 sm:px-4 sm:py-3">{row.label}</th>
              {columns.map((column, index) => (
                <td key={column.key} role="cell" className="min-w-0 break-words align-top sm:px-4 sm:py-2 sm:text-right">
                  <span aria-hidden="true" className="block text-xs text-platforma-subtle sm:hidden">{column.label}</span>
                  {row.cells[index]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    ) : <div className="px-4 py-5 text-sm text-platforma-subtle">{empty ?? t("analyticsWorkspace.empty")}</div>}
  </Card>;
}
