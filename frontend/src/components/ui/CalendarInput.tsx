import { CalendarDays } from "lucide-react";
import { forwardRef, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { cn } from "../../lib/cn";
import { useI18n } from "../../lib/i18n";
import { Button } from "./Button";
import { CalendarPopover } from "./CalendarPopover";
import { DateRangePicker, isCalendarDate } from "./DateRangePicker";
import type { InputProps } from "./Input";
import { calendarCaret, calendarText, maskCalendarText, parseCalendarText } from "./calendarText";

const inputClass = "platforma-focus-ring min-h-11 w-full min-w-0 rounded-control border border-platforma-control bg-surface-card px-3 text-sm font-medium text-platforma-text shadow-xs placeholder:text-platforma-faint hover:border-brand-500 disabled:cursor-not-allowed disabled:border-disabled-border disabled:bg-disabled-surface disabled:text-disabled-content disabled:opacity-100 read-only:bg-surface-warm read-only:text-platforma-subtle";

export const CalendarInput = forwardRef<HTMLInputElement, InputProps>(function CalendarInput(
  { label, error, leftIcon, rightIcon, calendarPurpose, className, id: suppliedId, "aria-describedby": describedBy, ...props }, ref,
) {
  const { t } = useI18n();
  const generatedId = useId();
  const id = suppliedId || generatedId;
  const input = useRef<HTMLInputElement>(null);
  const displayInput = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(() => calendarText(String(props.value ?? props.defaultValue ?? "")));
  const [textError, setTextError] = useState(false);
  const lastEmitted = useRef(String(props.value ?? props.defaultValue ?? ""));
  const emitting = useRef(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const dateTime = props.type === "datetime-local";
  const disabled = props.disabled || props.readOnly;
  useLayoutEffect(() => {
    const node = input.current;
    if (!node) return;
    // register()/reset() write through the forwarded native ref without an input event.
    const descriptor = Object.getOwnPropertyDescriptor(node, "value");
    if (!descriptor?.get || !descriptor.set) return;
    const sync = () => {
      lastEmitted.current = node.value;
      setText(calendarText(node.value));
      setTextError(false);
      node.setCustomValidity("");
    };
    Object.defineProperty(node, "value", {
      ...descriptor,
      set(value: string) { descriptor.set!.call(node, value); if (!emitting.current) sync(); },
    });
    sync();
    return () => { Object.defineProperty(node, "value", descriptor); };
  }, []);
  useEffect(() => {
    if (props.value === undefined || String(props.value) === lastEmitted.current) return;
    if (input.current) input.current.value = String(props.value);
    lastEmitted.current = String(props.value);
    setText(calendarText(String(props.value)));
    setTextError(false);
    input.current?.setCustomValidity("");
  }, [props.value]);
  useEffect(() => {
    const form = input.current?.form;
    const reset = () => requestAnimationFrame(() => {
      const value = input.current?.value || "";
      lastEmitted.current = value;
      setText(calendarText(value));
      setTextError(false);
      input.current?.setCustomValidity("");
    });
    form?.addEventListener("reset", reset);
    return () => form?.removeEventListener("reset", reset);
  }, []);
  const today = new Date();
  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  const current = draft || "";
  const date = current.split("T")[0];
  const time = current.split("T")[1] || "";
  const calendarLabel = label || props["aria-label"] || t("appointment.date");
  const min = typeof props.min === "string" ? props.min : undefined;
  const max = typeof props.max === "string" ? props.max : undefined;
  const check = document.createElement("input");
  check.type = props.type || "date";
  check.required = Boolean(props.required);
  if (min) check.min = min;
  if (max) check.max = max;
  if (props.step !== undefined) check.step = String(props.step);
  check.value = current;
  const valid = check.value === current && check.checkValidity() && (!current || isCalendarDate(date));
  function close(restore = true) { setDraft(null); if (restore) anchor.current?.focus(); }
  function emit(value: string) {
    if (!input.current || disabled) return;
    lastEmitted.current = value;
    // Use a native input event so controlled forms and register() receive the same value.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input.current, value);
    emitting.current = true;
    try { input.current.dispatchEvent(new Event("input", { bubbles: true })); }
    finally { emitting.current = false; }
  }
  function commit(value: string) {
    if (disabled) return;
    input.current?.setCustomValidity("");
    setTextError(false);
    setText(calendarText(value));
    emit(value);
    close();
  }
  function open() { if (!disabled) setDraft(input.current?.value || ""); }
  return <div className="platforma-calendar-field block min-w-0" data-disabled={disabled || undefined}>
    {label && <label htmlFor={id} className="mb-2 block text-sm font-semibold text-platforma-subtle">{label}</label>}
    <div className={cn("relative max-w-full", dateTime ? "w-[228px]" : "w-44")}>
      {leftIcon && <span aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-platforma-faint">{leftIcon}</span>}
      <input {...props} value={undefined} defaultValue={props.value ?? props.defaultValue} id={`${id}-value`} tabIndex={-1} aria-hidden="true" className="sr-only" ref={node => { input.current = node; if (typeof ref === "function") ref(node); else if (ref) ref.current = node; }}
        onFocus={() => displayInput.current?.focus()} onInvalid={event => { props.onInvalid?.(event); setTextError(true); displayInput.current?.focus(); }} />
      <input id={id} ref={displayInput} type="text" inputMode="numeric" autoComplete={props.autoComplete} disabled={props.disabled} readOnly={props.readOnly}
        placeholder={t(dateTime ? "calendar.dateTimePlaceholder" : "calendar.datePlaceholder")} value={text}
        aria-label={props["aria-label"]} aria-required={props.required || undefined}
        aria-describedby={[describedBy, error || textError ? `${id}-error` : null].filter(Boolean).join(" ") || undefined} aria-invalid={error || textError ? "true" : props["aria-invalid"]}
        className={cn(inputClass, "pr-12", leftIcon && "pl-10", (error || textError) && "border-platforma-danger hover:border-platforma-danger focus-visible:border-platforma-danger focus-visible:ring-platforma-danger/[0.18]", className)}
        onClick={props.onClick} onFocus={props.onFocus}
        onChange={event => {
          const raw = event.target.value;
          const digitsBefore = raw.slice(0, event.target.selectionStart ?? raw.length).replace(/\D/g, "").length;
          const next = maskCalendarText(raw, dateTime);
          setText(next);
          const parsed = parseCalendarText(next, dateTime);
          input.current?.setCustomValidity(parsed === null ? t("crmFilters.invalidDate") : "");
          emit(parsed ?? "");
          setTextError(false);
          requestAnimationFrame(() => displayInput.current?.setSelectionRange(calendarCaret(next, digitsBefore), calendarCaret(next, digitsBefore)));
        }}
        onBlur={event => {
          setTextError(Boolean(input.current && !input.current.validity.valid));
          if (input.current) props.onBlur?.({ ...event, target: input.current, currentTarget: input.current });
        }}
        onKeyDown={event => {
          props.onKeyDown?.(event);
          if (!event.defaultPrevented && event.key === "Backspace") {
            const field = event.currentTarget;
            const at = field.selectionStart || 0;
            if (at === field.selectionEnd && at > 0 && /[. :]/.test(field.value[at - 1])) field.setSelectionRange(Math.max(0, at - 2), at);
          }
          if (!event.defaultPrevented && (event.key === "F4" || (event.altKey && event.key === "ArrowDown"))) { event.preventDefault(); open(); }
        }} />
      <Button ref={anchor} type="button" variant="ghost" size="icon" className="absolute right-0 top-0 h-11 w-11" disabled={disabled}
        aria-label={t("calendar.openPicker", { label: calendarLabel })} aria-haspopup="dialog" aria-expanded={draft !== null} aria-controls={draft !== null ? `${id}-calendar` : undefined}
        onClick={() => draft === null ? open() : close()}><CalendarDays size={18} /></Button>
      {rightIcon && <span className="text-platforma-faint">{rightIcon}</span>}
    </div>
    {(error || textError) && <span id={`${id}-error`} role="alert" className="mt-1.5 block text-xs font-semibold text-platforma-danger">{error || t("crmFilters.invalidDate")}</span>}
    {draft !== null && !disabled && <CalendarPopover anchor={anchor} label={calendarLabel} id={`${id}-calendar`} onClose={close}>
      <DateRangePicker inline range={false} allowClear={false} label={calendarLabel} value={{ from: date, to: date }} today={todayKey} min={min?.slice(0, 10)} max={max?.slice(0, 10)}
        yearRange={calendarPurpose === "birth-date" ? { from: today.getFullYear() - 120, to: today.getFullYear() } : undefined}
        onChange={next => dateTime ? setDraft(`${next.from}T${time}`) : commit(next.from)} />
      {dateTime && <label className="mt-3 block text-sm font-medium">{t("appointment.time")}
        <input type="time" className={cn(inputClass, "mt-1.5")} value={time} step={props.step} required onChange={event => setDraft(`${date}T${event.target.value}`)} />
      </label>}
      <div className="mt-3 flex flex-wrap justify-end gap-2 border-t border-platforma-border pt-3">
        {!props.required && <Button type="button" variant="ghost" className="mr-auto min-h-11" onClick={() => commit("")}>{t("common.clear")}</Button>}
        <Button type="button" variant="secondary" className="min-h-11" onClick={() => close()}>{t("common.cancel")}</Button>
        {dateTime && <Button type="button" className="min-h-11" disabled={!valid || !current} onClick={() => { if (valid) commit(current); }}>{t("crmFilters.apply")}</Button>}
      </div>
    </CalendarPopover>}
  </div>;
});
