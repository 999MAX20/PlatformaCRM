import { Search, SlidersHorizontal } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { Button } from "../../../components/ui/Button";
import { Dialog } from "../../../components/ui/Overlay";
import { useI18n } from "../../../lib/i18n";
import { FinanceHeading, useFinanceScope } from "./FinanceWorkspace";
import type { Scope } from "./financeModel";

export function FinanceScreen({ title, actions, subtitle, children, testId, busy, scope }: {
  title: string; actions?: ReactNode; subtitle?: ReactNode; children: ReactNode;
  testId?: string; busy?: boolean; scope?: Scope;
}) {
  useFinanceScope(scope);
  return <section className="fin-screen" data-testid={testId} aria-busy={busy}>
    <FinanceHeading title={title} subtitle={subtitle}>
      {actions && <div className="fin-tools">{actions}</div>}
    </FinanceHeading>
    {children}
  </section>;
}

export function FinanceSearch({ label, value, onChange, maxLength = 200 }: {
  label: string; value: string; onChange: (value: string) => void; maxLength?: number;
}) {
  return <label className="fin-search-box">
    <Search size={16} aria-hidden />
    <input type="search" aria-label={label} placeholder={label} value={value} maxLength={maxLength}
      onChange={event => onChange(event.target.value)} />
  </label>;
}

export function Segments<K extends string>({ label, options, value, onChange, disabled }: {
  label: string; options: readonly { label: string; value: K }[]; value: K; onChange: (key: K) => void; disabled?: boolean;
}) {
  return <div className="fin-inner-tabs" role="group" aria-label={label}>
    {options.map(item => <button type="button" key={item.value} aria-pressed={value === item.value}
      disabled={disabled} onClick={() => onChange(item.value)}>{item.label}</button>)}
  </div>;
}

export function FiltersDialog({ children, applied, onOpen, onReset, onApply, busy, disabled }: {
  children: ReactNode; applied?: boolean; onOpen?: () => void; onReset?: () => void;
  onApply: () => void; busy?: boolean; disabled?: boolean;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const id = useId();
  return <>
    <Button type="button" className="fin-filters" variant="secondary" disabled={busy} aria-haspopup="dialog"
      onClick={() => { onOpen?.(); setOpen(true); }}>
      <SlidersHorizontal size={16} aria-hidden />{t("fin.filters")}{applied && <span className="sr-only">{t("fin.filtersActive")}</span>}
    </Button>
    <Dialog title={t("fin.filters")} size="md" open={open} onClose={() => setOpen(false)}
      backdropBlur={false} fitVisualViewport footer={<div className="fin-tools end">
        {onReset && <Button type="button" variant="ghost" disabled={busy} onClick={() => { onReset(); setOpen(false); }}>{t("common.reset")}</Button>}
        <Button type="submit" form={id} disabled={disabled} isLoading={busy}>{t("fin.apply")}</Button>
      </div>}>
      <form id={id} className="fin-filters-grid" onSubmit={event => {
        event.preventDefault();
        if (!busy && !disabled) { onApply(); setOpen(false); }
      }}>{children}</form>
    </Dialog>
  </>;
}

export function Records<T>({ label, rows, columns, rowKey, rowTestId }: {
  label: string; rows: readonly T[]; rowKey: (row: T) => string | number; rowTestId?: (row: T) => string;
  columns: readonly { title: string; numeric?: boolean; width?: string; cell: (row: T) => ReactNode }[];
}) {
  return <table className="fin-records" aria-label={label}>
    <thead><tr>{columns.map(({ title, width, numeric }, i) =>
      <th key={i} scope="col" style={{ width }} className={numeric ? "numeric" : undefined}>{title}</th>)}</tr></thead>
    <tbody>{rows.map(row => <tr key={rowKey(row)} data-testid={rowTestId?.(row)}>
      {columns.map(({ title, cell, numeric }, i) => <td className={numeric ? "numeric" : undefined} key={i}>
        <span className="fin-mobile-label" aria-hidden>{title}</span>{cell(row)}
      </td>)}
    </tr>)}</tbody>
  </table>;
}
