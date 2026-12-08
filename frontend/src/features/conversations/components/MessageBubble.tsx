import { Paperclip, Sparkles } from "lucide-react";

import type { InboxMessage } from "../../../api/inbox";
import { cn } from "../../../lib/cn";
import type { Translate } from "../conversationTypes";
import { formatMessageTime } from "../conversationUtils";
import { isCustomerHandoffNotice } from "../handoffPresentation";
import { AttachmentScanStatus } from "../../../components/crm/AttachmentScanStatus";
import { canOpenInboundMedia, InboundMediaFile } from "./InboundMediaFile";
import { VoiceMessageDownload, VoiceMessagePlayer } from "./VoiceMessagePlayer";

export function MessageBubble({ message, t, language, timeZone, businessName }: { message: InboxMessage; t: Translate; language: string; timeZone: string; businessName?: string }) {
  const handoffNotice = isCustomerHandoffNotice(message);
  const system = message.sender_type === "system" && !handoffNotice;
  const inbound = message.direction === "inbound";
  const ai = message.sender_type === "bot" || message.sender_type === "ai";
  const author = handoffNotice ? businessName || t("conversations.senderBusiness") : ai
    ? t("conversations.senderAssistant")
    : message.sender_type === "manager"
      ? t("conversations.senderManager")
      : t("conversations.senderClient");
  const time = formatMessageTime(message.created_at || message.sent_at, language, timeZone);
  const media = message.inbound_media;
  const voiceAttachments = media?.kind === "audio" ? (message.attachments || []).filter(attachment =>
    attachment.content_type.startsWith("audio/") && canOpenInboundMedia(attachment)) : [];
  const hasVoicePlayer = voiceAttachments.length > 0;

  if (system) {
    return (
      <div className="flex justify-center">
        <div className="max-w-[80%] rounded-full bg-surface-muted px-3 py-1.5 text-center text-xs font-bold text-platforma-muted">
          {message.text || t("conversations.emptyMessage")}
          {time ? <span className="ml-2 text-platforma-muted">{time}</span> : null}
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn("flex", inbound ? "justify-start" : "justify-end")}
      data-testid="conversation-message"
      data-message-direction={message.direction}
      data-message-sender={handoffNotice ? "clinic" : message.sender_type}
      data-message-status={message.status}
    >
      <div
        className={cn(
          "max-w-[min(85%,720px)] rounded-card border border-platforma-border bg-platforma-card px-3 py-2 text-sm font-medium leading-[22px] text-platforma-text shadow-xs",
          inbound ? "rounded-tl-md" : "rounded-tr-md",
          hasVoicePlayer && "w-[300px]",
        )}
        data-testid="conversation-message-bubble"
      >
        {media && !hasVoicePlayer && <p className="text-xs font-semibold text-platforma-subtle">{t(`conversations.media.kind.${media.kind}`)}</p>}
        {(message.text || !media) && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
          {message.text || t("conversations.emptyMessage")}
        </p>}
        {message.attachments?.length ? (
          <div className={cn("space-y-2 text-platforma-text", (!hasVoicePlayer || message.text) && "mt-3")}>
            {message.attachments.map((attachment) => {
              if (voiceAttachments.includes(attachment)) return <VoiceMessagePlayer key={attachment.id} attachment={attachment} t={t} />;
              if (media) return <InboundMediaFile key={attachment.id} attachment={attachment} t={t} />;
              return (
                <div key={attachment.id}>
                  <a
                    href={attachment.scan_status === "clean" ? attachment.download_url : undefined}
                    aria-disabled={attachment.scan_status !== "clean"}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center gap-2 rounded-control bg-surface-muted px-3 py-2 text-xs font-bold ring-1 ring-platforma-border"
                  >
                    <Paperclip size={14} />
                    <span className="min-w-0 flex-1 truncate">
                      {attachment.original_name}
                    </span>
                  </a>
                  <AttachmentScanStatus attachment={attachment} />
                </div>
              );
            })}
          </div>
        ) : null}
        {media && media.status !== "received" && (media.status !== "ready" || media.text) && <div className="mt-2 space-y-1">
          {media.status === "ready"
            ? <details className="text-sm">
                <summary className="platforma-focus-ring cursor-pointer rounded-control text-xs font-semibold">{t(media.kind === "audio" ? "conversations.media.transcript" : "conversations.media.extracted")}</summary>
                <p className="mt-1 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{media.text}</p>
              </details>
            : <p className="text-xs text-platforma-subtle" role={media.status === "pending" ? "status" : undefined}>{t(`conversations.media.status.${media.status}`)}</p>}
        </div>}
        <div className="mt-1 flex flex-wrap items-center justify-end gap-2 text-xs leading-4 text-platforma-subtle">
          <span className="inline-flex items-center gap-1">{ai ? <Sparkles size={12} /> : null}{author}</span>
          {time ? <span className="tabular-nums">{time}</span> : null}
          {voiceAttachments.map(attachment => <VoiceMessageDownload key={attachment.id} attachment={attachment} t={t} />)}
        </div>
      </div>
    </div>
  );
}
