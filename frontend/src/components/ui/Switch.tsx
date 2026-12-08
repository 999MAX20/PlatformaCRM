import type { ButtonHTMLAttributes } from "react";

import { cn } from "../../lib/cn";

type SwitchTone = "brand" | "ai" | "success";
type SwitchSize = "md" | "dense";

type SwitchProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onChange"> & {
  checked: boolean;
  label: string;
  isLoading?: boolean;
  onChange: (checked: boolean) => void;
  size?: SwitchSize;
  tone?: SwitchTone;
};

const toneClasses: Record<SwitchTone, string> = {
  brand: "border-brand-500 bg-brand-500 group-hover:bg-brand-600 group-active:bg-brand-800",
  ai: "border-ai-600 bg-ai-600 group-hover:bg-ai-700 group-active:bg-ai-700",
  success: "border-platforma-success bg-platforma-success group-hover:brightness-95 group-active:brightness-90",
};

const sizeClasses: Record<SwitchSize, { track: string; knob: string; translate: string }> = {
  md: {
    track: "h-7 w-12",
    knob: "h-[22px] w-[22px]",
    translate: "translate-x-5",
  },
  dense: {
    track: "h-6 w-10",
    knob: "h-[18px] w-[18px]",
    translate: "translate-x-4",
  },
};

export function Switch({
  checked,
  className,
  disabled,
  isLoading,
  label,
  onChange,
  size = "md",
  tone = "brand",
  ...props
}: SwitchProps) {
  const disabledState = Boolean(disabled || isLoading);
  const sizing = sizeClasses[size];

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-busy={isLoading || undefined}
      disabled={disabledState}
      onClick={() => onChange(!checked)}
      className={cn(
        "group relative inline-flex shrink-0 items-center justify-center rounded-full pointer-coarse:min-h-11 pointer-coarse:min-w-11",
        "focus-visible:outline-hidden focus-visible:ring-4 focus-visible:ring-[var(--platforma-focus-ring)] focus-visible:ring-offset-2",
        className,
      )}
      {...props}
    >
      <span aria-hidden="true" className={cn(
        "pointer-events-none inline-flex shrink-0 items-center rounded-full border p-0.5 transition duration-150",
        disabledState ? "border-disabled-border bg-disabled-surface" :
          checked ? toneClasses[tone] : "border-platforma-control bg-surface-muted group-hover:bg-surface-hover group-active:bg-brand-50",
        sizing.track,
      )}>
      <span
        className={cn(
          "block rounded-full shadow-xs transition-transform duration-150",
          disabledState ? "bg-disabled-content" : checked ? "bg-white" : "bg-platforma-control",
          sizing.knob,
          checked ? sizing.translate : "translate-x-0",
        )}
      />
      </span>
    </button>
  );
}

export function ToggleSwitch(props: SwitchProps) {
  return <Switch {...props} />;
}
