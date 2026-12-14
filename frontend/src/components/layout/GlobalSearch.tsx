import { useRecordSearch } from "../../hooks/useRecordSearch";
import { useClientSearch } from "../../hooks/useClientSearch";
import { ErrorState } from "../ui/StateViews";
import { CalendarCheck, ListChecks, MessageCircle, Search, User, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Link } from "react-router";

import { formatDateTime } from "../../lib/format";
import { cn } from "../../lib/cn";
import { useGlobalSecondarySearch } from "../../hooks/useGlobalSecondarySearch";
import { useI18n } from "../../lib/i18n";
import { usePatientRoute } from "../../features/medical/PatientWorkspaceScope";
import { Button } from "../ui/Button";
import type { Appointment, BotConversation, Client, Task } from "../../types";

type SearchItem = {
  id: string;
  title: string;
  subtitle: string;
  type: string;
  to: string;
  icon: typeof Search;
  haystack: string;
};

export function GlobalSearch() {
  const { t, language } = useI18n();
  const patientPath = usePatientRoute();
  const [open, setOpen] = useState(false);
  const [mobileExpanded, setMobileExpanded] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const resultsId = useId();
  const shouldLoadSearchData = open || mobileExpanded;
  const { tasks, conversations } = useGlobalSecondarySearch(query, shouldLoadSearchData);

  const recordSearchEnabled = shouldLoadSearchData;
  const recordSearch = useRecordSearch(query, recordSearchEnabled);

  const clientSearchEnabled = shouldLoadSearchData;
  const clientSearch = useClientSearch(query, clientSearchEnabled);
  const clients = { data: clientSearchEnabled ? clientSearch.clients : [] };

  const items = useMemo<SearchItem[]>(() => {
    const clientList = (clients.data || []) as Client[];
    const clientName = (id: number | null) => clientList.find((client) => client.id === id)?.full_name || "";

    return [
      ...clientList.map((client) => ({
        id: `client-${client.id}`,
        title: client.full_name,
        subtitle: [client.phone, client.email, client.source].filter(Boolean).join(" · "),
        type: "client",
        to: patientPath(`/app/clients?client=${client.id}`),
        icon: User,
        haystack: [client.full_name, client.phone, client.email, client.notes, client.source].join(" "),
      })),
      ...(recordSearch.records as Appointment[]).map((appointment) => ({
        id: `appointment-${appointment.id}`,
        title: appointment.client_name || t("records.fallback", { id: appointment.id }),
        subtitle: [appointment.service_name, ["created", "confirmed", "rescheduled"].includes(appointment.status) ? t("records.planned") : t(`status.${appointment.status}`), appointment.status === "confirmed" ? t("status.confirmed") : null, formatDateTime(appointment.start_at, undefined, true, language), appointment.notes].filter(Boolean).join(" · "),
        type: "appointment",
        to: `/app/appointments/${appointment.id}`,
        icon: CalendarCheck,
        haystack: [clientName(appointment.client), appointment.service_name, appointment.status, appointment.source, appointment.notes, appointment.start_at].join(" "),
      })),
      ...(conversations.rows as BotConversation[]).map((conversation) => ({
        id: `conversation-${conversation.id}`,
        title: conversation.client_name || conversation.external_user_id || `Conversation #${conversation.id}`,
        subtitle: [conversation.channel, conversation.status, conversation.last_message?.text].filter(Boolean).join(" · "),
        type: "conversation",
        to: `/app/conversations?conversation=${conversation.id}`,
        icon: MessageCircle,
        haystack: [conversation.client_name, conversation.client_phone, conversation.external_user_id, conversation.channel, conversation.status, conversation.last_message?.text].join(" "),
      })),
      ...(tasks.rows as Task[]).map((task) => ({
        id: `task-${task.id}`,
        title: task.title,
        subtitle: [task.client_name, t(`taskWorkspace.status.${task.status}`), t(`taskWorkspace.priority.${task.priority}`), task.due_at ? formatDateTime(task.due_at, undefined, true, language) : ""].filter(Boolean).join(" · "),
        type: "task",
        to: `/app/tasks?task=${task.id}`,
        icon: ListChecks,
        haystack: [task.title, task.description, clientName(task.client), task.status, task.priority].join(" "),
      })),
    ];
  }, [recordSearch.records, conversations.rows, clients.data, tasks.rows, t, language, patientPath]);

  const results = items;
  const groups = [
    { type: "client", state: clientSearch },
    { type: "appointment", state: recordSearch },
    { type: "conversation", state: conversations },
    { type: "task", state: tasks },
  ].filter(group => group.state.allowed);

  useEffect(() => {
    function handlePointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
        setMobileExpanded(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        setMobileExpanded(false);
        inputRef.current?.blur();
      }
    }

    function handleOpenSearch() {
      setMobileExpanded(true);
      openSearch();
    }

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("zani:open-global-search", handleOpenSearch);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("zani:open-global-search", handleOpenSearch);
    };
  }, []);

  function openSearch() {
    setOpen(true);
    window.setTimeout(() => inputRef.current?.focus(), 0);
  }

  function closeSearch() {
    setOpen(false);
    setMobileExpanded(false);
  }

  function clearSearch() {
    setQuery("");
    inputRef.current?.focus();
  }

  const typeLabels: Record<string, string> = {
    client: t("search.client"),
    lead: t("search.lead"),
    appointment: t("search.booking"),
    deal: t("search.deal"),
    conversation: t("search.conversation"),
    task: t("search.task"),
  };
  const placeholder = t("search.placeholder.global");

  return (
    <div ref={rootRef} onKeyDown={event => {
      if (!open || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      const links = Array.from(rootRef.current?.querySelectorAll<HTMLAnchorElement>("[data-search-result]") || []);
      const current = links.indexOf(document.activeElement as HTMLAnchorElement);
      if (event.target !== inputRef.current && current < 0) return;
      if (event.target === inputRef.current && ["Home", "End"].includes(event.key)) return;
      if (!links.length) return;
      event.preventDefault();
      const next = event.key === "Home" ? 0 : event.key === "End" ? links.length - 1
        : event.key === "ArrowDown" ? (current + 1) % links.length : (current <= 0 ? links.length : current) - 1;
      links[next].focus();
    }} className={mobileExpanded ? "absolute left-[4.35rem] top-1/2 z-[70] w-[var(--global-search-width)] -translate-y-1/2 lg:relative lg:left-auto lg:top-auto lg:w-full lg:translate-y-0" : "relative w-full"}>
      <Button
        className={cn("h-[52px] w-[52px] min-h-[52px] min-w-[52px] rounded-full px-0 lg:hidden", mobileExpanded && "hidden")}
        variant="ghost"
        aria-label={t("search.aria")}
        onClick={() => {
          setMobileExpanded(true);
          openSearch();
        }}
      >
        <Search size={24} strokeWidth={2.35} />
      </Button>

      <div
        className={cn(
          "w-full items-center gap-3 border border-platforma-border bg-surface-card px-3 text-sm shadow-xs",
          "lg:flex lg:min-w-0",
          mobileExpanded ? "flex h-[52px] min-w-0 rounded-full lg:h-10 lg:rounded-control" : "hidden h-10 rounded-control",
        )}
      >
        <Search size={18} className="shrink-0 text-platforma-faint" />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
              aria-haspopup="dialog"
          enterKeyHint="search"
          aria-expanded={open}
          aria-controls={open ? resultsId : undefined}
          name="crm-global-search"
          autoComplete="off"
          className="min-w-0 flex-1 bg-transparent text-sm font-semibold text-platforma-text outline-hidden placeholder:text-platforma-faint"
          aria-label={t("search.aria")}
          placeholder={placeholder}
          value={query}
          onFocus={() => setOpen(true)}
          onChange={(event) => {
            setQuery(event.target.value);
            setOpen(true);
          }}
        />
        {query || mobileExpanded ? (
          <button type="button" className="platforma-focus-ring grid h-8 w-8 place-items-center rounded-control text-platforma-faint hover:bg-surface-hover hover:text-platforma-text" onClick={query ? clearSearch : closeSearch} aria-label={t(query ? "search.clear" : "search.close")}>
            <X size={20} />
          </button>
        ) : null}
      </div>

      {open ? (
        <div className="absolute left-[-3.6rem] top-full z-[70] mt-2 w-[calc(100vw-1.5rem)] rounded-card border border-platforma-border bg-surface-card p-3 shadow-premium lg:left-1/2 lg:w-[min(560px,calc(100vw-8rem))] lg:-translate-x-1/2">
          <div id={resultsId} role="dialog" aria-label={t("search.aria")} className="max-h-[min(62vh,420px)] space-y-1 overflow-auto">
            {groups.map(({ type, state }) => <section key={type} aria-label={typeLabels[type]}>
            {(results.some(item => item.type === type) || state.loading || state.error) ? <h2 className="px-3 pt-2 text-xs font-semibold text-platforma-subtle">{typeLabels[type]}</h2> : null}
            {results.filter(item => item.type === type).map((item) => {
              const Icon = item.icon;
              return (
                <Link
                  key={item.id}
                  data-search-result
                  to={item.to}
                  onClick={closeSearch}
                  className="platforma-focus-ring flex min-h-[62px] items-start gap-3 rounded-control px-3 py-3 transition hover:bg-surface-hover active:scale-[0.99]"
                >
                  <div className="grid h-10 w-10 shrink-0 place-items-center rounded-control bg-surface-muted text-platforma-subtle">
                    <Icon size={18} />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <p className="truncate font-semibold text-platforma-ink">{item.title}</p>
                      <span className="rounded-full bg-surface-muted px-2 py-0.5 text-[11px] font-semibold text-platforma-faint">{typeLabels[item.type] || item.type}</span>
                    </div>
                    <p className="mt-1 line-clamp-1 text-xs text-platforma-faint">{item.subtitle || t("search.noMeta")}</p>
                  </div>
                </Link>
              );
            })}
            {state.loading ? <p role="status" className="p-3">{t("common.loading")}</p> : null}
            {state.error ? <ErrorState error={state.error} onReadRetry={() => state.refetch({ cancelRefetch: false })} retrying={state.isFetching} /> : null}
            {state.hasNextPage && !state.error ? <Button className="w-full" disabled={state.loading || state.isFetchingNextPage} onClick={() => void state.fetchNextPage()}>{typeLabels[type]} · {t("common.showMore")}</Button> : null}
            </section>)}
            {!results.length && groups.every(({ state }) => !state.loading && !state.error) ? <p role="status" className="px-3 py-6 text-center text-sm text-platforma-faint">{t("search.empty")}</p> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
