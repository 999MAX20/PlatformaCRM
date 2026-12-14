import { Check, CheckCheck, ChevronDown, ChevronRight, FolderOpen, Info, MoreHorizontal, Stethoscope, X, type LucideIcon } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type HTMLAttributes, type KeyboardEvent, type ReactNode } from "react";
import { useI18n } from "../../lib/i18n";
import { appointmentDisplayStatus } from "../calendar/appointmentDisplayStatus";
import type { Appointment } from "../../types";
import "./workspace.css";
import "./responsive.css";

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { icon?: LucideIcon; kind?: string };
export function Button({ icon: Symbol, children, kind = "", className = "", ...props }: ButtonProps) {
  return <button type="button" className={["act", kind, className].filter(Boolean).join(" ")} {...props}>
    {Symbol && <Symbol size={17} aria-hidden />}{children}
  </button>;
}

export function Icon({ label, ...props }: ButtonProps & { label: string }) {
  return <Button title={label} aria-label={label} kind="icon" {...props} />;
}

export function LinkBtn(props: ButtonProps) {
  return <Button kind="link" {...props} />;
}

type Heading = { title: ReactNode; children?: ReactNode; desc?: ReactNode; icon?: LucideIcon };
export function Head({ title, children, icon: Symbol, desc }: Heading) {
  return <div className="group-title">
    <div className="grow"><h2>{Symbol && <Symbol size={19} aria-hidden />}{title}</h2>{desc && <p className="hint">{desc}</p>}</div>
    {children}
  </div>;
}

export function Badge({ kind = "", icon: Symbol, children }: { kind?: string; icon?: LucideIcon; children: ReactNode }) {
  return <span className={"badge " + kind}>{Symbol && <Symbol size={14} aria-hidden />}{children}</span>;
}

export function Status({ visit }: { visit: Appointment }) {
  const { t } = useI18n();
  const status = appointmentDisplayStatus(visit);
  const [kind, icon]: [string, LucideIcon?] = status === "visit_in_progress" ? ["blue", Stethoscope]
    : status === "completed" || status === "visit_completed" ? ["muted", CheckCheck] : status === "confirmed" ? ["green", Check]
    : status === "cancelled" || status === "no_show" ? ["red"] : ["plain"];
  return <Badge kind={kind} icon={icon}>{t(`status.${status}`)}</Badge>;
}

export function Tagline({ items, className = "" }: { items: ReactNode[]; className?: string }) {
  return <div className={"meta " + className}>{items.filter(Boolean).map((item, i) => <span key={i}>{item}</span>)}</div>;
}

export function Block({ className = "", ...props }: HTMLAttributes<HTMLElement>) {
  return <section className={"block-ui " + className} {...props} />;
}

export function Row({ icon: Symbol, label, detail, children, onClick, extra, className = "", title }: {
  icon?: LucideIcon; label: ReactNode; detail?: ReactNode; children?: ReactNode; onClick?: () => void;
  extra?: ReactNode; className?: string; title?: string;
}) {
  const before = <>{Symbol && <Symbol className="ink2" size={18} aria-hidden />}
    <span className="grow"><strong>{label}</strong>{detail && <small>{detail}</small>}</span></>;
  return onClick ? <button type="button" title={title} className={"line-item clickable " + className} onClick={onClick}>
    {before}{children}{extra ?? <ChevronRight size={17} aria-hidden />}
  </button> : <div className={"line-item " + className}>{before}{children}</div>;
}

export function Empty({ title, desc, children, icon: Symbol = FolderOpen, className = "" }: Heading & { className?: string }) {
  return <div className={"nothing " + className}><Symbol size={26} aria-hidden />
    <div><strong>{title}</strong>{desc && <p className="hint">{desc}</p>}</div>{children}
  </div>;
}

export function Banner({ title, desc, children, icon: Symbol = Info, kind = "", ...props }: Heading & { kind?: string } & Omit<HTMLAttributes<HTMLDivElement>, "title">) {
  return <div className={"notice " + kind} {...props}><Symbol size={19} aria-hidden />
    <div className="grow"><strong>{title}</strong>{desc && <p>{desc}</p>}</div>{children}
  </div>;
}

export function Switch<K extends string>({ opts, value, choose, name, className = "" }: {
  opts: Record<K, string>; value: K; choose: (key: K) => void; name: string; className?: string;
}) {
  return <div className={"switch " + className} aria-label={name} role="group">
    {(Object.keys(opts) as K[]).map(key => <button type="button" key={key} aria-pressed={value === key} onClick={() => choose(key)}>{opts[key]}</button>)}
  </div>;
}

export function useWidth() {
  const [width, set] = useState(window.innerWidth);
  useEffect(() => {
    const resize = () => set(window.innerWidth);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  return width;
}

/** Keep a focused field clear of the fixed action row when a phone keyboard opens. */
export function useEditorViewport() {
  useEffect(() => {
    const viewport = window.visualViewport;
    let frame = 0;
    function reveal() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const field = document.activeElement;
        if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return;
        const work = field.closest(".pv-work");
        if (!work || field.closest("dialog, [role=dialog]")) return;
        const rect = field.getBoundingClientRect();
        const top = (viewport?.offsetTop ?? 0) + 64;
        const bar = work.querySelector<HTMLElement>(".actions-ui");
        const edge = top - 64 + (viewport?.height ?? innerHeight);
        const bottom = Math.min(edge, bar && getComputedStyle(bar).position === "fixed"
          ? bar.getBoundingClientRect().top : edge) - 12;
        const delta = rect.top < top || rect.height > bottom - top
          ? rect.top - top : Math.max(0, rect.bottom - bottom);
        if (Math.abs(delta) > 1) window.scrollBy({ top: delta, behavior: "instant" });
      });
    }
    window.addEventListener("resize", reveal);
    viewport?.addEventListener("resize", reveal);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", reveal);
      viewport?.removeEventListener("resize", reveal);
    };
  }, []);
}

export type MenuAction = { label: string; icon?: LucideIcon; onSelect: () => void; disabled?: boolean; selected?: boolean };
type Option = MenuAction | false | null | undefined;
export function MenuBox({ trigger, items, title, kind = "icon", icon: Symbol = MoreHorizontal, children, extraClass = "" }: {
  title: string; items: Option[]; kind?: string; icon?: LucideIcon; children?: ReactNode; trigger?: ReactNode; extraClass?: string;
}) {
  const [open, set] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const label = useId();
  function close() {
    ref.current?.querySelector("button")?.focus({ preventScroll: true });
    set(false);
  }
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (!ref.current?.contains(event.target as Node)) set(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);
  useLayoutEffect(() => {
    if (!open) return;
    const popup = ref.current?.querySelector<HTMLElement>(".options");
    if (!popup) return;
    const box = popup.getBoundingClientRect();
    if (box.left < 8) popup.style.right = String(box.left - 8) + "px";
    if (box.bottom > innerHeight - 8 && box.top > innerHeight / 2) {
      popup.style.top = "auto";
      popup.style.bottom = "calc(100% + 8px)";
    }
    const rect = popup.getBoundingClientRect();
    popup.style.maxHeight = Math.max(108, rect.top < 0 ? rect.bottom - 8 : innerHeight - rect.top - 8) + "px";
  }, [open]);
  function keys(event: KeyboardEvent<HTMLDivElement>) {
    if (open && event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); return; }
    const boundary = open && (event.key === "Home" || event.key === "End");
    if (!boundary && !["ArrowDown", "ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    set(true);
    const direction = event.key === "ArrowDown" ? 1 : -1;
    requestAnimationFrame(() => {
      const buttons = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>(".options button:not(:disabled)") ?? []);
      const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (!buttons.length) return;
      const next = boundary ? (event.key === "Home" ? 0 : buttons.length - 1)
        : at < 0 ? (direction > 0 ? 0 : buttons.length - 1) : (at + direction + buttons.length) % buttons.length;
      const item = buttons[next];
      item.focus({ preventScroll: true });
      const menu = item.closest<HTMLElement>(".options");
      if (menu) {
        const bounds = menu.getBoundingClientRect();
        const rect = item.getBoundingClientRect();
        if (rect.top < bounds.top) menu.scrollTop += rect.top - bounds.top;
        else if (rect.bottom > bounds.bottom) menu.scrollTop += rect.bottom - bounds.bottom;
      }
    });
  }
  if (!items.some(Boolean) && !children) return null;
  return <div ref={ref} className={"dropdown " + extraClass} onKeyDown={keys}>
    <Button kind={kind} id={label} aria-expanded={open} aria-label={title} title={title} onClick={() => set(!open)}>
      {trigger ?? <Symbol size={19} aria-hidden />}
    </Button>
    {open && <div className="options end" role="group" aria-labelledby={label}>
      {children}
      {items.filter((item): item is MenuAction => Boolean(item)).map(({ label: text, icon: Pic, onSelect, disabled, selected }, index) =>
        <button key={index} type="button" disabled={disabled} className={selected ? "current" : ""} onClick={() => { close(); onSelect(); }}>
          {Pic && <Pic size={17} aria-hidden />}<span>{text}</span>{selected && <Check size={16} aria-hidden />}
        </button>)}
    </div>}
  </div>;
}

export type TabOption = { value: string; label: string };
export function Tabs({ list, active, choose, title, sub = false, cap, prefix }: {
  list: TabOption[]; active: string; choose: (tab: string) => void; title: string; sub?: boolean; cap?: number; prefix?: string;
}) {
  const { t } = useI18n();
  const width = useWidth();
  const count = cap ?? (width < 370 ? 2 : width < 580 ? 3 : width < 720 ? 4 : 9);
  const top = list.slice(0, count);
  const selected = list.find(item => item.value === active);
  if (selected && !top.includes(selected)) top[top.length - 1] = selected;
  const others = list.filter(item => !top.includes(item));
  const ref = useRef<HTMLElement>(null);
  function shift(event: KeyboardEvent<HTMLButtonElement>) {
    if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const index = list.findIndex(item => item.value === active);
    const next = event.key === "Home" ? 0 : event.key === "End" ? list.length - 1 :
      (index + (event.key === "ArrowLeft" ? -1 : 1) + list.length) % list.length;
    choose(list[next].value);
    requestAnimationFrame(() => ref.current?.querySelector<HTMLButtonElement>('[aria-current="page"]')?.focus({ preventScroll: true }));
  }
  return <nav aria-label={title} className={"tabs-ui " + (sub ? "small-tabs " : "") + (others.length ? "folded" : "")} ref={ref}>
    {top.map(({ value, label }) => <button type="button" key={value} id={prefix ? prefix + "-tab-" + value : undefined}
      onKeyDown={shift} aria-current={active === value ? "page" : undefined} onClick={() => choose(value)}>{label}</button>)}
    {others.length > 0 && <MenuBox title={t("dental.page.otherTabs") + ", " + title} trigger={<>{t("dental.page.more")} <ChevronDown size={16} aria-hidden /></>} kind="link"
      items={others.map(({ value, label }) => ({ label, onSelect: () => choose(value) }))} />}
  </nav>;
}

export function Sheet({ title, desc, children, footer, onClose, kind = "", pending }: Heading & {
  onClose: () => void; footer?: ReactNode; kind?: "wide-sheet" | "drawer" | ""; pending?: boolean;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    const node = ref.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return <dialog ref={ref} aria-labelledby={id} className={"sheet-ui " + kind} onCancel={event => {
    event.preventDefault();
    event.stopPropagation();
    if (!pending) onClose();
  }} onClick={event => { if (!pending && event.target === event.currentTarget) onClose(); }}>
    <div className="sheet-wrap">
      <div className="sheet-header">
        <div className="grow"><h2 id={id}>{title}</h2>{desc && <small>{desc}</small>}</div>
        <Icon label={t("common.close")} icon={X} onClick={onClose} disabled={pending} />
      </div>
      <div className="sheet-content">{children}</div>
      {footer && <div className="sheet-actions">{footer}</div>}
    </div>
  </dialog>;
}
