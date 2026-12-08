import type { AgentTurn } from "../../api/aiConversations";

const recoveryTopics = {
  clients: /^(?:пациент\p{L}*|клиент\p{L}*|patient(?:s)?|client(?:s)?)$/u,
  tasks: /^(?:задач\p{L}*|напоминан\p{L}*|тапсырма\p{L}*|task(?:s)?|reminder(?:s)?)$/u,
  appointments: /^(?:при[её]м(?:а|ы|ов|е|ом|у|ам|ах|ами)?|запис[ьи]|қабылдау\p{L}*|appointment(?:s)?|visit(?:s)?)$/u,
  calendar: /^(?:календар\p{L}*|күнтізбе\p{L}*|calendar)$/u,
} as const;

type RecoveryTopic = keyof typeof recoveryTopics;
type RecoveryTurn = Pick<AgentTurn, "status" | "redacted" | "error_code" | "completed_steps">;

export function formyRecoveryTopic(turn: RecoveryTurn & Pick<AgentTurn, "message">, pathname: string): RecoveryTopic | undefined {
  if (turn.redacted || turn.status !== "failed" || turn.completed_steps || !["voice_action_unavailable", "invalid_action_plan", "voice_one_operation"].includes(turn.error_code)) return;
  const words = turn.message.toLowerCase().match(/[\p{L}\p{M}]+/gu) ?? [];
  const matches = (Object.keys(recoveryTopics) as RecoveryTopic[]).filter(topic => words.some(word => recoveryTopics[topic].test(word)));
  if (matches.length === 1) return matches[0];
  if (matches.length === 2 && matches.includes("calendar") && matches.includes("appointments")) return "calendar";
  if (matches.length > 1) return;

  const section = pathname.split("/")[2];
  if (section === "patients") return "clients";
  if (section === "appointments") return "calendar";
  if (section === "clients" || section === "tasks" || section === "calendar") return section;
}

export function formyTurnRecovery(turn: RecoveryTurn) {
  if (turn.redacted) return { edit: false, retry: false };
  if (turn.status === "clarifying" || turn.status === "awaiting_confirmation") return { edit: true, retry: false };
  if (turn.status !== "failed") return { edit: false, retry: false };

  switch (turn.error_code) {
    case "access_changed":
      return { message: "agentChat.accessDenied", edit: false, retry: false };
    case "voice_action_unavailable":
      return { message: "voice.error.voice_action_unavailable", edit: true, retry: false };
    case "voice_one_operation":
      return { message: "voice.error.voice_one_operation", edit: true, retry: false };
    case "invalid_action_plan":
      return { message: "voice.error.invalidActionPlan", edit: true, retry: false };
    default:
      return { message: turn.completed_steps > 0 ? "agentChat.failedText" : "voice.error.turnInterrupted", edit: true, retry: true };
  }
}
