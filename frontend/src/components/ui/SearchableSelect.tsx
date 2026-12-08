import { Check, ChevronDown, Search, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";

import { cn } from "../../lib/cn";
import { useI18n } from "../../lib/i18n";
import { Button } from "./Button";
import { ErrorState } from "./StateViews";
import { PopoverSurface } from "./Overlay";

export type SearchableSelectOption = {
  value: string;
  label: string;
  description?: string;
  searchText?: string;
};

type SearchableSelectProps = {
  label?: string;
  value: string;
  options: SearchableSelectOption[];
  placeholder?: string;
  emptyLabel?: string;
  emptyAction?: ReactNode;
  error?: string;
  disabled?: boolean;
  className?: string;
  onChange: (value: string) => void;
  selectedOption?: SearchableSelectOption;
  remote?: {
    onSearch: (query: string) => void;
    onOpen: (open: boolean) => void;
    loading: boolean;
    error: unknown;
    retry: () => Promise<unknown>;
    hasMore: boolean;
    loadMore: () => void;
    loadingMore: boolean;
  };
};

export function SearchableSelect({
  label,
  value,
  options,
  placeholder,
  emptyLabel,
  emptyAction,
  error,
  disabled,
  className,
  onChange,
  remote,
  selectedOption: providedSelection,
}: SearchableSelectProps) {
  const { t } = useI18n();
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const labelId = useId();
  const errorId = useId();
  const valueId = useId();
  const listboxId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeValue, setActiveValue] = useState<string>();
  const selectedOption = providedSelection || options.find((option) => option.value === value);
  const displayPlaceholder = placeholder || t("common.select");
  const normalizedQuery = query.trim().toLowerCase();
  const filteredOptions = useMemo(() => {
    if (remote) return options;
    if (!normalizedQuery) return options.slice(0, 80);
    return options
      .filter((option) => `${option.label} ${option.description || ""} ${option.searchText || ""}`.toLowerCase().includes(normalizedQuery))
      .slice(0, 80);
  }, [normalizedQuery, options, remote]);

  const optionIndex = filteredOptions.findIndex(option => option.value === activeValue);
  const activeIndex = activeValue === "" ? 0 : optionIndex < 0 ? -1 : optionIndex + 1;
  const activeId = open && !remote?.loading && activeIndex >= 0 ? `${listboxId}-option-${activeIndex}` : undefined;

  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  useEffect(() => {
    if (!open) setActiveValue(undefined);
  }, [open]);

  useEffect(() => { remote?.onSearch(query); }, [query, remote?.onSearch]);
  useEffect(() => { remote?.onOpen(open); }, [open, remote?.onOpen]);

  useEffect(() => {
    function handleClick(event: MouseEvent) {
      if (!wrapperRef.current?.contains(event.target as Node)) {
        setOpen(false);
        setQuery("");
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, []);

  useEffect(() => {
    if (open) requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);

  function selectValue(nextValue: string) {
    onChange(nextValue);
    setOpen(false);
    setQuery("");
    requestAnimationFrame(() => triggerRef.current?.focus());
  }

  return (
    <div ref={wrapperRef} className={cn("relative block", className)} onKeyDown={(event) => {
      if (open && event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        setQuery("");
        requestAnimationFrame(() => triggerRef.current?.focus());
      }
    }}>
      {label ? <span id={labelId} className="mb-2 block text-sm font-semibold text-platforma-subtle">{label}</span> : null}
      <div className="relative">
        <button
          ref={triggerRef}
          type="button"
          disabled={disabled}
          className={cn(
            "platforma-focus-ring flex min-h-11 w-full items-center justify-between gap-3 rounded-control border border-platforma-control bg-surface-card px-3 py-2 text-left text-sm font-semibold text-platforma-text shadow-xs transition hover:border-brand-500 hover:bg-surface-hover disabled:cursor-not-allowed disabled:border-disabled-border disabled:bg-disabled-surface disabled:text-disabled-content disabled:opacity-100",
            value && "pr-16 pointer-coarse:pr-20",
          )}
          aria-labelledby={label ? `${labelId} ${valueId}` : valueId}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? errorId : undefined}
          aria-controls={open ? listboxId : undefined}
          aria-expanded={open}
          aria-haspopup="listbox"
          onClick={() => setOpen((state) => !state)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              setOpen(false);
              setQuery("");
            }
            if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              setOpen(true);
            }
          }}
        >
          <span id={valueId} className={cn("min-w-0 truncate", !selectedOption && "text-platforma-faint")}>
            {selectedOption?.label || displayPlaceholder}
          </span>
          <ChevronDown aria-hidden="true" size={17} className={cn("shrink-0 text-platforma-faint transition", open && "rotate-180 text-brand-700")} />
        </button>
        {value ? (
          <button
            type="button"
            disabled={disabled}
            className={cn(
              "platforma-focus-ring absolute right-9 grid h-7 w-7 pointer-coarse:h-11 pointer-coarse:w-11 pointer-coarse:right-7 -translate-y-1/2 place-items-center rounded-control text-platforma-faint transition hover:bg-surface-hover hover:text-platforma-text disabled:cursor-not-allowed",
              "top-1/2",
            )}
            aria-label={`${t("common.clearSelection")}: ${label || displayPlaceholder}`}
            onClick={() => selectValue("")}
          >
            <X aria-hidden="true" size={14} />
          </button>
        ) : null}

      </div>
      {error ? <p id={errorId} role="alert" className="mt-1 text-sm text-platforma-danger">{error}</p> : null}
      {open ? (
        <PopoverSurface className="absolute left-0 right-0 top-full z-50 mt-2 overflow-hidden">
          <div className="border-b border-platforma-border p-2">
            <div className="relative">
              <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-platforma-faint" />
              <input
                ref={inputRef}
                value={query}
                role="combobox"
                aria-expanded={open}
                aria-activedescendant={activeId}
                onChange={(event) => {
                  setActiveValue(undefined);
                  setQuery(event.target.value);
                }}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                    event.preventDefault();
                    if (remote?.loading) return;
                    const last = filteredOptions.length;
                    const next = event.key === "ArrowDown"
                      ? (activeIndex + 1) % (last + 1)
                      : (activeIndex <= 0 ? last : activeIndex - 1);
                    setActiveValue(next === 0 ? "" : filteredOptions[next - 1].value);
                  }
                  if (event.key === "Enter") {
                    event.preventDefault();
                    if (remote?.loading) return;
                    const next = activeIndex === 0 ? "" : filteredOptions[Math.max(0, activeIndex - 1)]?.value;
                    if (next !== undefined) selectValue(next);
                  }
                }}
                className="platforma-focus-ring h-10 w-full rounded-control border border-platforma-control bg-surface-card pl-9 pr-3 text-sm font-semibold text-platforma-text placeholder:text-platforma-faint"
                placeholder={t("common.search")}
                aria-label={t("common.search")}
                aria-controls={listboxId}
              />
            </div>
          </div>
          <div className="max-h-72 overflow-y-auto p-1">
            <div id={listboxId} role="listbox" aria-label={label || displayPlaceholder}>
              <button
                type="button"
                id={`${listboxId}-option-0`}
                tabIndex={-1}
                role="option"
                aria-selected={!value}
                className={cn(
                  "platforma-focus-ring flex w-full items-center justify-between gap-3 rounded-control px-3 py-2.5 text-left text-sm font-semibold transition",
                  activeId === `${listboxId}-option-0` && "outline outline-brand-500 -outline-offset-2",
                  !value ? "bg-brand-50 text-brand-700 ring-1 ring-brand-100" : "text-platforma-subtle hover:bg-surface-hover hover:text-platforma-text",
                )}
                onClick={() => selectValue("")}
              >
                <span className="min-w-0 overflow-hidden break-words leading-5 [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:2]">{emptyLabel || displayPlaceholder}</span>
                {!value ? <Check aria-hidden="true" size={16} className="shrink-0" /> : null}
              </button>
              {filteredOptions.map((option, index) => {
                const isSelected = option.value === value;
                const id = `${listboxId}-option-${index + 1}`;
                return (
                  <button
                    key={option.value}
                    type="button"
                    id={id}
                    tabIndex={-1}
                    role="option"
                    aria-selected={isSelected}
                    className={cn(
                      "platforma-focus-ring flex w-full items-start justify-between gap-3 rounded-control px-3 py-2.5 text-left text-sm font-semibold transition",
                      activeId === id && "outline outline-brand-500 -outline-offset-2",
                      isSelected ? "bg-brand-50 text-brand-700 ring-1 ring-brand-100" : "text-platforma-subtle hover:bg-surface-hover hover:text-platforma-text",
                    )}
                    onClick={() => selectValue(option.value)}
                  >
                    <span className="min-w-0">
                      <span className="block overflow-hidden break-words leading-5 [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:2]">{option.label}</span>
                      {option.description ? <span className="mt-0.5 block overflow-hidden break-words text-xs font-semibold leading-4 text-platforma-faint [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:2]">{option.description}</span> : null}
                    </span>
                    {isSelected ? <Check aria-hidden="true" size={16} className="mt-0.5 shrink-0" /> : null}
                  </button>
                );
              })}
            </div>
            {remote?.loading ? <p role="status" className="px-3 py-4 text-sm">{t("common.loading")}</p> : null}
            {remote?.error ? <ErrorState error={remote.error} onReadRetry={remote.retry} retrying={remote.loading || remote.loadingMore} /> : null}
            {remote?.hasMore && !remote.error ? <Button type="button" className="w-full" disabled={remote.loading || remote.loadingMore} onClick={remote.loadMore}>{t("common.showMore")}</Button> : null}
            {!filteredOptions.length && !remote?.loading && !remote?.error ? <div className="px-3 py-4"><p className="text-sm font-semibold text-platforma-faint">{t("common.noResults")}</p>{emptyAction}</div> : null}
          </div>
        </PopoverSurface>
      ) : null}
    </div>
  );
}
