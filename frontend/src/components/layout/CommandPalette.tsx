import { useRecordSearch } from "../../hooks/useRecordSearch";
import { formatDateTime } from "../../lib/format";
import { useClientSearch } from "../../hooks/useClientSearch";
import { ErrorState } from "../ui/StateViews";
import { Button } from "../ui/Button";
import { Plus, Search, Settings, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";

import { useAuth } from "../../features/auth/AuthProvider";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { useEntityData } from "../../hooks/useEntityData";
import { cn } from "../../lib/cn";
import { useI18n } from "../../lib/i18n";
import { useDentalWorkspace, usePatientRoute } from "../../features/medical/PatientWorkspaceScope";
import { canOpenAIAgents, hasPermission } from "../../lib/permissions";

type CommandDefinition = {
  id: string;
  label: string;
  hint: string;
  to: string;
  icon: typeof Search;
  priority: number;
  resource?: string;
  action?: string;
};

function commandScore(source: string, query: string) {
  const normalizedSource = source.toLowerCase().replace(/\s+/g, " ").trim();
  const normalizedQuery = query.toLowerCase().replace(/\s+/g, " ").trim();
  if (!normalizedQuery) return 1;
  if (!normalizedSource) return 0;
  if (normalizedSource === normalizedQuery) return 1000;
  if (normalizedSource.startsWith(normalizedQuery)) return 800 - normalizedSource.length / 100;
  const index = normalizedSource.indexOf(normalizedQuery);
  if (index >= 0) return 600 - index - normalizedSource.length / 100;
  let cursor = 0;
  let score = 300;
  for (const char of normalizedQuery) {
    cursor = normalizedSource.indexOf(char, cursor);
    if (cursor === -1) return 0;
    cursor += 1;
    score -= 1;
  }
  return Math.max(1, score - normalizedSource.length / 100);
}

export function CommandPalette({ onClose }: { onClose: () => void }) {
  const { t, language } = useI18n();
  const patientPath = usePatientRoute();
  const dental = useDentalWorkspace();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const { user } = useAuth();
  const { business } = useActiveBusiness();
  const businessId = business?.id;
  const canViewClients = hasPermission(user, businessId, "clients");
  const canViewServices = dental ? hasPermission(user, businessId, "clinic_services", "update") : hasPermission(user, businessId, "settings");
  const canViewRecords = hasPermission(user, businessId, "appointments");
  const { services } = useEntityData({
    clients: false,
    leads: false,
    services: canViewServices,
  });

  const recordSearch = useRecordSearch(query);
  const clientSearch = useClientSearch(query);
  const clients = { data: clientSearch.clients };

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  const commands = useMemo(() => {
    const staticCommands: CommandDefinition[] = [
      { id: "create-record", label: t("appointments.create"), hint: t("appointments.title"), to: "/app/appointments?create=1", icon: Plus, priority: 20, resource: "appointments", action: "create" },
      { id: "open-records", label: t("appointments.title"), hint: t("records.pipeline"), to: "/app/appointments", icon: Search, priority: 10, resource: "appointments" },
      { id: "open-clients", label: t("command.openClients"), hint: t("nav.clients"), to: "/app/clients", icon: Search, priority: 10, resource: "clients" },
      { id: "open-messages", label: t("command.openMessages"), hint: t("nav.conversations"), to: "/app/conversations", icon: Search, priority: 10, resource: "conversations" },
      { id: "open-settings", label: t("command.openSettings"), hint: t("nav.settings"), to: "/app/settings", icon: Settings, priority: 10, resource: "settings", action: "update" },
      { id: "open-ai-agents", label: t("command.openAiAgents"), hint: t("nav.aiAgents"), to: "/app/ai-agents", icon: Search, priority: 10, resource: "ai_automation" },
    ].filter((command) => (!dental || command.id !== "create-record" || canViewRecords) && (command.id === "open-ai-agents"
      ? canOpenAIAgents(user, businessId, dental)
      : !command.resource || hasPermission(user, businessId, command.resource, command.action)));
    const recordCommands = recordSearch.records.map(record => ({
      id: `record-${record.id}`,
      label: record.client_name || t("records.fallback", { id: record.id }),
      hint: [record.service_name, formatDateTime(record.start_at, business?.timezone, true, language)].filter(Boolean).join(" · "),
      to: `/app/appointments/${record.id}`,
      icon: Search,
      priority: 5,
    }));
    const clientCommands = (canViewClients ? clients.data || [] : []).map((client) => ({
      id: `client-${client.id}`,
      label: client.full_name,
      hint: [t("command.typeClient"), client.phone || client.email].filter(Boolean).join(" · "),
      to: `/app/clients?client=${client.id}`,
      icon: Search,
      priority: 3,
    }));
    const serviceCommands = (canViewServices ? services.data || [] : []).map((service) => ({
      id: `service-${service.id}`,
      label: service.name,
      hint: t("command.typeService"),
      to: `/app/business/services?service=${service.id}`,
      icon: Search,
      priority: 2,
    }));
    return [...staticCommands, ...recordCommands, ...clientCommands, ...serviceCommands];
  }, [businessId, canViewClients, canViewRecords, canViewServices, dental, clients.data, recordSearch.records, business?.timezone, language, services.data, t, user]);
  const ranked = commands
    .map((command) => ({ command, score: ((command.id.startsWith("client-") || command.id.startsWith("record-")) ? (query.trim() ? 800 : 1) : commandScore(`${command.label} ${command.hint}`, query)) + command.priority }))
    .filter((item) => !query.trim() || item.score > item.command.priority)
    .sort((a, b) => b.score - a.score)
    .map((item) => item.command);
  const otherCommands = new Set(ranked.filter(item => !item.id.startsWith("client-") && !item.id.startsWith("record-")).slice(0, 10));
  const filtered = ranked.filter(item => item.id.startsWith("client-") || item.id.startsWith("record-") || otherCommands.has(item));

  return (
    <div className="platforma-overlay-backdrop fixed inset-0 z-[80] p-4" onClick={onClose}>
      <div className="mx-auto mt-20 max-w-xl overflow-hidden rounded-card border border-platforma-border bg-surface-card shadow-premium" onClick={(event) => event.stopPropagation()}>
        <div className="flex items-center gap-3 border-b border-platforma-border px-4 py-3">
          <Search size={18} className="text-platforma-faint" />
          <input
            autoFocus
            className="min-w-0 flex-1 bg-transparent text-sm font-semibold text-platforma-ink outline-hidden placeholder:text-platforma-faint"
            placeholder={t("command.placeholder")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <button type="button" className="platforma-focus-ring grid h-8 w-8 place-items-center rounded-control text-platforma-faint hover:bg-surface-hover hover:text-platforma-ink" onClick={onClose}>
            <X size={17} />
          </button>
        </div>
        <div className="max-h-[420px] overflow-y-auto p-2">
          {filtered.length ? filtered.map((command, index) => {
            const Icon = command.icon;
            return (
              <button
                key={command.id}
                data-testid={`command-${command.id}`}
                type="button"
                className={cn("platforma-focus-ring flex w-full items-center gap-3 rounded-control px-3 py-3 text-left transition", index === 0 ? "bg-brand-50" : "hover:bg-surface-hover")}
                onClick={() => {
                  navigate(patientPath(command.to));
                  onClose();
                  setQuery("");
                }}
              >
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-control bg-surface-card text-brand-700 shadow-xs">
                  <Icon size={17} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold text-platforma-ink">{command.label}</span>
                  <span className="block truncate text-xs font-semibold text-platforma-faint">{command.hint}</span>
                </span>
                <span className="shrink-0 rounded-control bg-surface-muted px-2 py-1 text-[11px] font-semibold text-platforma-faint">Cmd K</span>
              </button>
            );
          }) : !clientSearch.loading && !clientSearch.error && !recordSearch.loading && !recordSearch.error ? (
            <p className="px-3 py-8 text-center text-sm font-semibold text-platforma-faint">{t("command.empty")}</p>
          ) : null}
          {recordSearch.loading ? <p role="status">{t("common.loading")}</p> : null}
          {recordSearch.error ? <ErrorState error={recordSearch.error} onReadRetry={() => recordSearch.refetch({ cancelRefetch: false })} retrying={recordSearch.isFetching} /> : null}
          {recordSearch.hasNextPage && !recordSearch.error ? <Button disabled={recordSearch.loading || recordSearch.isFetchingNextPage} onClick={() => void recordSearch.fetchNextPage()}>{t("appointments.title")} · {t("common.showMore")}</Button> : null}
          {clientSearch.loading ? <p role="status">{t("common.loading")}</p> : null}
          {clientSearch.error ? <ErrorState error={clientSearch.error} onReadRetry={() => clientSearch.refetch({ cancelRefetch: false })} retrying={clientSearch.isFetching} /> : null}
          {clientSearch.hasNextPage && !clientSearch.error ? <Button disabled={clientSearch.loading || clientSearch.isFetchingNextPage} onClick={() => void clientSearch.fetchNextPage()}>{t("common.showMore")}</Button> : null}
        </div>
      </div>
    </div>
  );
}
