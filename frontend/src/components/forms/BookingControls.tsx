import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Ellipsis, Info } from "lucide-react";
import { useI18n } from "../../lib/i18n";

export function BookingDisclosure({ label, icon, children, className = "" }: {
  label: string; icon?: "info" | "actions"; children: ReactNode; className?: string;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  return <div className={`bk-disclosure ${className}`} ref={root}
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}
    onKeyDown={e => {
      if (open && e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }
    }}>
    <button type="button" ref={trigger} aria-expanded={open} aria-controls={id}
      aria-label={label} onClick={() => setOpen(!open)}>
      {icon === "info" ? <Info size={16} /> : icon === "actions" ? <Ellipsis size={18} /> :
        <>{label}<ChevronDown size={14} /></>}
    </button>
    <div id={id} className="bk-popover" hidden={!open} onClick={event => {
      if ((event.target as HTMLElement).closest("button")) setOpen(false);
    }}>{children}</div>
  </div>;
}

export function BookingSecondary({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const [compact, setCompact] = useState(() => window.innerWidth < 880);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 879px)");
    const update = () => setCompact(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return compact ? <BookingDisclosure label={t("booking.moreActions")} icon="actions">{children}</BookingDisclosure> : <>{children}</>;
}

// The caller can request a single initial tab. The booking form still owns
// availability, async preparation, dirty-state checks and all subsequent changes.
export const BookingInitialTab = createContext<"visit" | "payment" | "materials" | "team" | "plan" | "documents" | null>(null);

export function BookingTabs<T extends string>({ active, primary, additional, select, labels, prefix, disabled, moreAction }: {
  active: T; primary: T[]; additional: T[]; select: (tab: T, focus: boolean) => void;
  moreAction?: ReactNode;
  labels: Record<T, string>; prefix: string; disabled: boolean;
}) {
  const { t } = useI18n();
  const [width, setWidth] = useState(window.innerWidth);
  useEffect(() => {
    const resize = () => setWidth(window.innerWidth);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  const initial = useContext(BookingInitialTab);
  const initialized = useRef(false);
  useEffect(() => {
    if (!initial || disabled || initialized.current) return;
    initialized.current = true;
    const permitted = [...primary, ...additional].find(value => value === String(initial));
    if (active === "visit" && permitted && permitted !== active) select(permitted, false);
  }, [active, initial, primary, additional, disabled, select]);
  const count = width >= 880 ? 6 : width >= 710 ? 5 : width >= 560 ? 4 : width >= 420 ? 3 : width >= 360 ? 2 : 1;
  const shown = primary.slice(0, count);
  if (!shown.includes(active)) shown.splice(count - 1, 1, active);
  const all = [...primary, ...additional];
  const more = all.filter(item => !shown.includes(item));
  return <div className="bk-tabs">
    <div role="tablist" aria-label={t("clients.card.sections")} onKeyDown={e => {
      const index = all.indexOf(active);
      const next = { Home: 0, End: all.length - 1, ArrowRight: (index + 1) % all.length,
        ArrowLeft: (index - 1 + all.length) % all.length }[e.key];
      if (next === undefined || e.altKey || e.ctrlKey) return;
      e.preventDefault();
      if (!disabled) select(all[next], true);
    }}>
      {shown.map(item => <button type="button" key={item} role="tab" id={`${prefix}-tab-${item}`}
        aria-selected={item === active} aria-controls={item === active ? `${prefix}-panel-${item}` : undefined}
        tabIndex={item === active ? 0 : -1} disabled={disabled} onClick={() => select(item, false)}>{t(labels[item])}</button>)}
    </div>
    {(!!more.length || !!moreAction) && <BookingDisclosure label={t("booking.more")}>
      {more.map(item => <button key={item} type="button" disabled={disabled} onClick={() => select(item, true)}>{t(labels[item])}</button>)}
      {moreAction}
    </BookingDisclosure>}
  </div>;
}
