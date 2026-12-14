import { SlidersHorizontal, X } from "lucide-react";
import { useId, useState, type FormEventHandler, type ReactNode, type Ref } from "react";

import { cn } from "../../lib/cn";
import { useI18n } from "../../lib/i18n";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Overlay";

export function CrmListWorkspace({ children, title, backLink, actions, testId, busy, ref, ariaLabel, headingClassName }: {
  children: ReactNode;
  title: string;
  backLink?: ReactNode;
  actions?: ReactNode;
  testId: string;
  busy?: boolean;
  ref?: Ref<HTMLElement>;
  ariaLabel?: string;
  headingClassName?: string;
}) {
  return <section ref={ref} tabIndex={ref ? -1 : undefined} className="flex min-w-0 flex-col gap-3 pt-2" data-testid={testId}
    aria-label={ariaLabel} aria-busy={busy}>
    <div className={cn(actions ? "flex flex-wrap items-center justify-between gap-2" : backLink ? "flex items-center justify-between gap-2 lg:justify-start" : "lg:sr-only", headingClassName)}>
      <div className={actions ? "flex min-w-0 flex-wrap items-center gap-2" : "contents"}>
        <h1 className="min-w-0 text-lg font-semibold leading-snug lg:sr-only">{title}</h1>
        {backLink}
      </div>
      {actions}
    </div>
    {children}
  </section>;
}

export function CrmListToolbar({ children, testId, onSubmit, compactFilters, className }: {
  children: ReactNode;
  testId?: string;
  onSubmit?: FormEventHandler<HTMLFormElement>;
  compactFilters?: boolean;
  className?: string;
}) {
  if (onSubmit) {
    return <form data-testid={testId} onSubmit={onSubmit}
      className={cn(compactFilters
        ? "grid min-w-0 grid-cols-2 items-end gap-2 sm:flex sm:flex-wrap"
        : "grid min-w-0 items-end gap-2 min-[360px]:grid-cols-2 sm:grid-cols-3 xl:w-fit xl:grid-flow-col xl:grid-cols-none xl:auto-cols-[minmax(9rem,11rem)]", className)}>
      {children}
    </form>;
  }

  return <div data-testid={testId} className={cn("flex min-w-0 flex-wrap items-center gap-2", className)}>
    {children}
  </div>;
}

export function CrmListFilterDialog({ children, onOpen, onApply, disabled, applyDisabled }: {
  children: ReactNode;
  onOpen: () => void;
  onApply: () => void;
  disabled?: boolean;
  applyDisabled?: boolean;
}) {
  const { t } = useI18n();
  const formId = useId();
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const label = t("crmFilters.advanced");

  return <>
    <Button variant="secondary" type="button" className="min-h-11" disabled={disabled}
      aria-label={label} aria-haspopup="dialog" aria-expanded={open} onClick={event => {
        if (event.currentTarget.form && !event.currentTarget.form.reportValidity()) return;
        onOpen();
        setOpen(true);
      }}>
      <SlidersHorizontal aria-hidden="true" size={16} />
      <span className="sm:hidden">{t("crmFilters.filters")}</span><span className="hidden sm:inline">{label}</span>
    </Button>
    <Dialog open={open} title={label} size="sm" onClose={close} footer={
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" type="button" className="min-h-11" onClick={close}>{t("common.cancel")}</Button>
        <Button type="submit" form={formId} className="min-h-11" disabled={disabled || applyDisabled}>{t("crmFilters.apply")}</Button>
      </div>
    }>
      <form id={formId} className="grid gap-3" onSubmit={event => {
        event.preventDefault();
        event.stopPropagation();
        if (disabled || applyDisabled) return;
        onApply();
        close();
      }}>{children}</form>
    </Dialog>
  </>;
}

export function CrmListAppliedFilters({ filters, disabled }: {
  filters: { key: string; label: string; clear: () => void }[];
  disabled?: boolean;
}) {
  const { t } = useI18n();
  if (!filters.length) return null;
  return <div role="group" aria-label={t("crmFilters.activeFilters")} className="flex flex-wrap gap-2">
    {filters.map(filter => <Button key={filter.key} type="button" variant="ghost" size="sm" disabled={disabled}
      className="min-h-11 bg-surface-muted text-start sm:min-h-8"
      aria-label={`${t("crmFilters.remove")}: ${filter.label}`} onClick={filter.clear}>
      <span className="min-w-0 break-words">{filter.label}</span><X aria-hidden="true" size={14} className="shrink-0" />
    </Button>)}
  </div>;
}
