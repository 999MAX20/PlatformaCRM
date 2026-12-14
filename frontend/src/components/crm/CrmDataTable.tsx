import { CSSProperties, ReactNode } from "react";

import { cn } from "../../lib/cn";
import { surfaceClass } from "../ui/Card";

export function CrmDataTable({
  toolbar,
  children,
  className,
  contentClassName,
  style,
  footer,
  busy,
  testId,
}: {
  toolbar?: ReactNode;
  children: ReactNode;
  className?: string;
  contentClassName?: string;
  style?: CSSProperties;
  footer?: ReactNode;
  busy?: boolean;
  testId?: string;
}) {
  return (
    <section className={cn(surfaceClass, "min-w-0 overflow-hidden", className)} style={style} aria-busy={busy} data-testid={testId}>
      {toolbar ? <div className="border-b border-platforma-border bg-surface-card px-4 py-2">{toolbar}</div> : null}
      <div className={cn("min-h-0", contentClassName)}>{children}</div>
      {footer}
    </section>
  );
}
