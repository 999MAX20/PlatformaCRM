import type { InboxConversation, InboxMessage } from "../../api/inbox";

export function isCustomerHandoffNotice(message: InboxMessage): boolean {
  return message.direction === "outbound"
    && message.sender_type === "system"
    && typeof message.payload_json?.customer_handoff_notice === "number";
}

export function handoffReasonKey(conversation: InboxConversation): string {
  if (conversation.handoff_reason === "Review the WhatsApp attachment.") return "conversations.media.review";
  switch (conversation.ai_safety?.reason) {
    case "human_request": return "conversations.handoffReason.human";
    case "complaint_request": return "conversations.handoffReason.complaint";
    case "configured_handoff": return "conversations.handoffReason.rule";
    default: return "conversations.handoffReason.default";
  }
}
