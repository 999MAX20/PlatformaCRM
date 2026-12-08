import type { ReactNode } from "react";

import { Button } from "../../../components/ui/Button";

export function ConnectionCard({ title, description, icon, status, action, actionId, secondary, disabled, onOpen }: {
  title: string;
  description: string;
  icon: ReactNode;
  status?: ReactNode;
  action: string;
  actionId?: string;
  secondary?: boolean;
  disabled?: boolean;
  onOpen: () => void;
}) {
  return (
    <section aria-label={title} className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2.5 rounded-card border border-platforma-border bg-surface-card px-3 py-2.5 sm:gap-x-3 sm:px-4">
      <div className="grid size-9 shrink-0 place-items-center [&>*]:max-h-full [&>*]:max-w-full" aria-hidden="true">{icon}</div>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h2 className="text-sm font-bold leading-5 text-platforma-text">{title}</h2>
          {status}
        </div>
        <p className="mt-0.5 break-words text-sm leading-5 text-platforma-subtle">{description}</p>
      </div>
      <Button type="button" id={actionId} data-focus-return-id={actionId} variant={secondary ? "secondary" : "primary"}
        className="min-h-10 max-w-28 justify-self-end whitespace-normal px-2.5 text-center leading-tight sm:max-w-36 sm:px-3"
        aria-label={`${action} — ${title}`} disabled={disabled} onClick={onOpen}>
        {action}
      </Button>
    </section>
  );
}
