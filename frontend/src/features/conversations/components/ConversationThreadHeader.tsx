import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, PauseCircle, PlayCircle, UserCheck } from "lucide-react";
import type { InboxConversation } from "../../../api/inbox";
import type { ActionMenuItem } from "../../../components/ui/ActionMenu";
import { Button } from "../../../components/ui/Button";
import type { Translate } from "../conversationTypes";
import { channelLabel, conversationTitle } from "../conversationUtils";
import { InboxMemoryControl } from "./InboxMemoryControl";
import { Pill, Tooltip } from "./ConversationPrimitives";

type Props = {
  selected: InboxConversation;
  headerActions?: ReactNode;
  threadMenu: ActionMenuItem[];
  canUpdate: boolean;
  canToggleBot: boolean;
  onMobileClose: () => void;
  onAssign: () => void;
  assignPending: boolean;
  onToggleBot: () => void;
  toggleBotPending: boolean;
  t: Translate;
};

export function ConversationThreadHeader({ selected, headerActions, threadMenu, canUpdate, canToggleBot, onMobileClose, onAssign, assignPending, onToggleBot, toggleBotPending, t }: Props) {
  const headerRef = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(true);
  useLayoutEffect(() => {
    const header = headerRef.current;
    if (!header) return;
    const observer = new ResizeObserver(([entry]) => setCompact(entry.contentRect.width < 760));
    observer.observe(header);
    return () => observer.disconnect();
  }, []);
  const botLabel = t(selected.bot_enabled ? "conversations.pauseBot" : "conversations.enableBot");
  const botPaused = selected.bot_enabled === false;
  const botDisabled = !canToggleBot || toggleBotPending || selected.status !== "open" || (!selected.bot_enabled && selected.ai_safety?.calls_remaining === 0);
  const menuItems: ActionMenuItem[] = [
    ...(compact ? [
      { key: "assign", label: t("conversations.takeDialog"), icon: UserCheck, disabled: !canUpdate || assignPending, onSelect: onAssign },
      { key: "toggle-bot", label: botLabel, icon: selected.bot_enabled ? PauseCircle : PlayCircle, disabled: botDisabled, onSelect: onToggleBot },
    ].filter(item => item.key === "toggle-bot" ? canToggleBot : canUpdate) : []),
    ...threadMenu,
  ];
  return (
    <div ref={headerRef} data-testid="inbox-thread-header" className="flex min-h-[72px] shrink-0 items-center gap-2 border-b border-platforma-border bg-platforma-card px-3 py-3 lg:px-4">
      <Button variant="ghost" size="icon" className="h-11 w-11 shrink-0 lg:hidden" aria-label={t("common.back")} onClick={onMobileClose}><ArrowLeft size={18} /></Button>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          {selected.channel === "whatsapp" ? <img src="/integrations_logos/whatsapp.png" alt="WhatsApp" className="h-5 w-5 shrink-0" /> : null}
          <h2 title={conversationTitle(selected, t)} className="truncate text-base font-bold leading-6 text-platforma-text">{conversationTitle(selected, t)}</h2>
        </div>
        <div className="mt-1 flex min-w-0 items-center gap-1.5 text-xs leading-4 text-platforma-subtle">
          {selected.channel !== "whatsapp" ? <span className="shrink-0">{channelLabel(selected.channel, t)}</span> : null}
          {compact && botPaused ? <Pill className="bg-[var(--platforma-warning-soft)] text-platforma-warning ring-platforma-warning/30">{t("conversations.botPaused")}</Pill> : null}
          {compact && !botPaused ? <span className="truncate">· {t("conversations.botActive")}</span> : null}
          {selected.assigned_to_email ? <span title={selected.assigned_to_email} className="truncate">· {selected.assigned_to_email}</span> : null}
        </div>
        {selected.ai_safety?.off_topic ? <Pill className="mr-1 mt-1 bg-surface-muted text-platforma-muted">{t("customerSafety.offTopicBadge")}</Pill> : null}
        {selected.handoff_required ? <Pill className="mt-1 bg-[var(--platforma-warning-soft)] text-platforma-warning ring-platforma-warning/20">{t("conversations.needsOperator")}</Pill> : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {!compact ? <>
          {canUpdate && <Tooltip label={t("conversations.assignTooltip")}><Button data-conversation-action-id="assign" variant="secondary" size="sm" className="whitespace-nowrap" disabled={!canUpdate} isLoading={assignPending} onClick={onAssign} aria-label={t("conversations.takeDialog")}><UserCheck size={16} />{t("conversations.takeDialog")}</Button></Tooltip>}
          {canToggleBot && <Tooltip label={botLabel}><Button data-conversation-action-id="toggle-bot" data-bot-state={botPaused ? "paused" : "active"} variant={botPaused ? "warning" : "secondary"} size="sm" className="whitespace-nowrap" disabled={botDisabled} isLoading={toggleBotPending} onClick={onToggleBot} aria-label={botLabel}>
            {selected.bot_enabled ? <PauseCircle size={16} /> : <PlayCircle size={16} />}
            {t(selected.bot_enabled ? "conversations.botActive" : "conversations.botPaused")}
          </Button></Tooltip>}
        </> : null}
        {headerActions}
        <InboxMemoryControl key={selected.id} conversation={selected} items={menuItems} />
      </div>
    </div>
  );
}
