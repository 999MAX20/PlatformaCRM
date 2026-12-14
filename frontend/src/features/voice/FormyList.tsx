import { Children, createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useI18n } from "../../lib/i18n";

export const FormyListContext = createContext({ small: false, conversation: "" });

/** One scroll area belongs to chat. Expanding a list must not scroll the reader to the end. */
export function FormyList({ children, count, load, label }: {
  children: ReactNode; count?: number; load?: (shown: number) => Promise<boolean>; label?: string;
}) {
  const { t } = useI18n();
  const { small } = useContext(FormyListContext);
  const pageSize = small ? 3 : 5;
  const [expanded, setExpanded] = useState(0);
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const busy = useRef(false);
  const list = useRef<HTMLUListElement>(null);
  const focusIndex = useRef<number | null>(null);
  const rows = Children.toArray(children);
  const total = count ?? rows.length;
  const shown = Math.min(expanded || pageSize, rows.length);
  const more = Math.min(5, (load ? total : rows.length) - shown);
  useLayoutEffect(() => {
    const index = focusIndex.current;
    if (index == null) return;
    focusIndex.current = null;
    const row = list.current?.children[index] as HTMLElement | undefined;
    if (!row) return;
    const first = row.querySelector<HTMLElement>("a,button") ?? row;
    if (first === row) row.tabIndex = -1;
    first.focus({ preventScroll: true });
    row.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [shown]);
  async function change() {
    if (busy.current) return;
    busy.current = true;
    try {
      if (more > 0 && load) {
        setState("loading");
        if (!await load(shown)) return;
      }
      focusIndex.current = more > 0 ? shown : 0;
      setExpanded(more > 0 ? shown + more : 0);
      setState("idle");
    } catch {
      setState("error");
    } finally {
      busy.current = false;
    }
  }
  return <div className="formy-list min-w-0" data-formy-collection="">
    <ul ref={list} aria-label={label} className="divide-y divide-platforma-border">{rows.slice(0, shown)}</ul>
    {state === "error" && <p className="text-platforma-danger" role="alert">{t("voice.list.loadError")}</p>}
    {(total > shown || expanded > pageSize) && <div className="flex flex-wrap items-center justify-between gap-x-2 text-sm">
      {total > shown && <span role="status" className="text-platforma-subtle">{t("voice.list.partial", { shown, total })}</span>}
      {(more > 0 || expanded > pageSize) && <button type="button" className="platforma-focus-ring min-h-9 text-start font-medium text-brand-700 underline-offset-4 hover:underline [@media(pointer:coarse)]:min-h-11"
        onClick={() => void change()} aria-disabled={state === "loading"} aria-busy={state === "loading"}>
        {state === "error" ? t("common.retry") : more > 0 ? t("voice.list.more", { n: more }) : t("voice.list.less")}
      </button>}
    </div>}
  </div>;
}
