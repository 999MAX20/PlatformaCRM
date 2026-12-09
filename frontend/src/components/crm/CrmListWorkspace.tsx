import type { FormEventHandler, ReactNode } from "react";

export function CrmListWorkspace({ children, title, backLink, testId, busy }: {
  children: ReactNode;
  title: string;
  backLink?: ReactNode;
  testId: string;
  busy?: boolean;
}) {
  return <section className="flex min-w-0 flex-col gap-3 pt-2" data-testid={testId} aria-busy={busy}>
    <div className={backLink ? "flex items-center justify-between gap-2 lg:justify-start" : "lg:sr-only"}>
      <h1 className="min-w-0 text-lg font-semibold leading-snug lg:sr-only">{title}</h1>
      {backLink}
    </div>
    {children}
  </section>;
}

export function CrmListToolbar({ children, testId, onSubmit }: {
  children: ReactNode;
  testId: string;
  onSubmit?: FormEventHandler<HTMLFormElement>;
}) {
  if (onSubmit) {
    return <form data-testid={testId} onSubmit={onSubmit}
      className="grid min-w-0 items-end gap-2 min-[360px]:grid-cols-2 sm:grid-cols-3 xl:w-fit xl:grid-flow-col xl:grid-cols-none xl:auto-cols-[minmax(9rem,11rem)]">
      {children}
    </form>;
  }

  return <div data-testid={testId} className="flex min-w-0 flex-wrap items-center gap-2">
    {children}
  </div>;
}
