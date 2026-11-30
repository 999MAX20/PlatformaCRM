import { useId, type Dispatch, type SetStateAction, type ReactNode } from "react";
import { Input } from "../../../components/ui/Input";
import { Select } from "../../../components/ui/Select";
import { Textarea } from "../../../components/ui/Textarea";
import { useI18n } from "../../../lib/i18n";
import type { BotDraftState } from "../aiAgentsTypes";

const defaults = {
  allow_first_off_topic: true, off_topic_handoff_after: 3, calls_per_24h: 30,
  messages_per_minute: 12, max_message_chars: 4000, repeat_handoff_after: 3,
  directed_abuse_action: "boundary" as "boundary" | "handoff",
  handoff_reply: "",
};
type SafetySettings = typeof defaults;

function readSettings(settings: Record<string, unknown>): SafetySettings {
  const source = settings.customer_safety;
  const value = source && typeof source === "object" && !Array.isArray(source) ? source as Record<string, unknown> : {};
  return {
    allow_first_off_topic: typeof value.allow_first_off_topic === "boolean" ? value.allow_first_off_topic : true,
    off_topic_handoff_after: typeof value.off_topic_handoff_after === "number" ? value.off_topic_handoff_after : 3,
    calls_per_24h: typeof value.calls_per_24h === "number" ? value.calls_per_24h : 30,
    messages_per_minute: typeof value.messages_per_minute === "number" ? value.messages_per_minute : 12,
    max_message_chars: typeof value.max_message_chars === "number" ? value.max_message_chars : 4000,
    repeat_handoff_after: typeof value.repeat_handoff_after === "number" ? value.repeat_handoff_after : 3,
    directed_abuse_action: value.directed_abuse_action === "handoff" ? "handoff" : "boundary",
    handoff_reply: typeof value.handoff_reply === "string" ? value.handoff_reply : "",
  };
}

export function CustomerSafetySettings({ botDraft, setBotDraft, canManage, children }: {
  botDraft: BotDraftState; setBotDraft: Dispatch<SetStateAction<BotDraftState>>; canManage: boolean;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const replyHintId = useId();
  const config = readSettings(botDraft.settings_json);
  const change = (patch: Partial<SafetySettings>) => setBotDraft(current => ({
    ...current, settings_json: { ...current.settings_json, customer_safety: { ...readSettings(current.settings_json), ...patch } },
  }));
  return <section aria-labelledby="customer-safety-title" className="space-y-4 border-b border-platforma-border pb-5">
    <h3 id="customer-safety-title" className="text-base font-semibold text-midnight">{t("customerSafety.title")}</h3>
    <p className="text-sm text-platforma-subtle">{t("customerSafety.handoffWhen")}</p>
    <Textarea className="min-h-20 py-2" rows={2} maxLength={500} label={t("customerSafety.handoffReply")}
      placeholder={t("customerSafety.handoffReplyDefault")} aria-describedby={replyHintId}
      disabled={!canManage} value={config.handoff_reply}
      onChange={event => change({ handoff_reply: event.target.value })} />
    <p id={replyHintId} className="text-sm text-platforma-subtle">{t("customerSafety.handoffReplyHint")}</p>
    <Select density="compact" className="min-h-11 sm:min-h-9 sm:py-1 [&>span]:whitespace-normal [&>span]:text-clip"
      label={t("customerSafety.directedAbuse")} value={config.directed_abuse_action} disabled={!canManage}
      onChange={event => change({ directed_abuse_action: event.target.value === "handoff" ? "handoff" : "boundary" })}
      options={[
        { value: "boundary", label: t("customerSafety.abuseBoundary") },
        { value: "handoff", label: t("customerSafety.abuseHandoff") },
      ]} />
    <Select density="compact" className="min-h-11 sm:min-h-9 sm:py-1 [&>span]:whitespace-normal [&>span]:text-clip" label={t("customerSafety.offTopicLimit")}
      value={config.off_topic_handoff_after === 1 ? "1:0" : `${config.off_topic_handoff_after}:${Number(config.allow_first_off_topic)}`} disabled={!canManage}
      onChange={event => {
        const [count, reply] = event.target.value.split(":").map(Number);
        change({ off_topic_handoff_after: count, allow_first_off_topic: Boolean(reply) });
      }}
      options={[
        ...[1, 2, 3].map(count => ({ value: `${count}:${count === 1 ? 0 : 1}`, label: t(`aiAgents.actions.offTopic${count}`) })),
        ...(!config.allow_first_off_topic && config.off_topic_handoff_after !== 1
          ? [{ value: `${config.off_topic_handoff_after}:0`, label: t("aiAgents.actions.offTopicSaved", { count: config.off_topic_handoff_after }) }] : []),
      ]} />
    <p className="text-sm text-platforma-subtle">{t("aiAgents.actions.offTopicHint")}</p>
    <details>
      <summary className="platforma-focus-ring min-h-11 cursor-pointer py-3 text-sm font-semibold">{t("customerSafety.processingLimits")}</summary>
      <div className="grid gap-4 pt-3 sm:grid-cols-2">
      {children}
      <Input className="sm:min-h-9" type="number" min={1} max={30} step={1} label={t("customerSafety.callLimit")} disabled={!canManage}
        value={config.calls_per_24h} onChange={event => change({ calls_per_24h: Number(event.target.value) })} />
      <Input className="sm:min-h-9" type="number" min={3} max={30} step={1} label={t("customerSafety.messageRate")} disabled={!canManage}
        value={config.messages_per_minute} onChange={event => change({ messages_per_minute: Number(event.target.value) })} />
      <Input className="sm:min-h-9" type="number" min={2} max={10} step={1} label={t("customerSafety.repeatLimit")} disabled={!canManage}
        value={config.repeat_handoff_after} onChange={event => change({ repeat_handoff_after: Number(event.target.value) })} />
      <Input className="sm:min-h-9" type="number" min={256} max={8000} step={1} label={t("customerSafety.messageLength")} disabled={!canManage}
        value={config.max_message_chars} onChange={event => change({ max_message_chars: Number(event.target.value) })} />
      </div>
      <p className="mt-3 text-sm text-platforma-subtle">{t("customerSafety.budgetHint")}</p>
    </details>
    <p className="text-sm text-platforma-subtle">{t("customerSafety.requiredPolicy")}</p>
  </section>;
}
