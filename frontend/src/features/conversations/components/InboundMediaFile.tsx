import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Download, Paperclip } from "lucide-react";

import { fileAttachmentsApi } from "../../../api/fileAttachments";
import { AttachmentScanStatus } from "../../../components/crm/AttachmentScanStatus";
import { Button } from "../../../components/ui/Button";
import type { FileAttachment } from "../../../types";
import type { Translate } from "../conversationTypes";

const previewImages = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

export function canOpenInboundMedia(attachment: FileAttachment) {
  return attachment.scan_status === "clean" && Boolean(attachment.download_url);
}

export async function downloadInboundMedia(attachment: FileAttachment) {
  const blob = await fileAttachmentsApi.downloadBlob(attachment.id);
  const href = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = href;
  link.download = attachment.original_name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(href), 1000);
}

export function InboundMediaFile({ attachment, t }: { attachment: FileAttachment; t: Translate }) {
  const [preview, setPreview] = useState<Blob | null>(null);
  const [url, setUrl] = useState("");
  const audio = attachment.content_type.startsWith("audio/");
  const image = previewImages.has(attachment.content_type);
  const clean = canOpenInboundMedia(attachment);
  const action = useMutation({
    mutationFn: async (mode: "preview" | "download") => {
      if (mode === "preview") return fileAttachmentsApi.downloadBlob(attachment.id);
      await downloadInboundMedia(attachment);
      return null;
    },
    onSuccess: blob => { if (blob) setPreview(blob); },
  });

  useEffect(() => {
    if (!preview || !clean) return;
    const href = URL.createObjectURL(preview);
    setUrl(href);
    return () => URL.revokeObjectURL(href);
  }, [preview, clean]);

  return <div className="space-y-2 rounded-control bg-surface-muted p-2.5">
    <div className="flex min-w-0 items-start gap-2 text-xs font-semibold">
      <Paperclip size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
      <span className="[overflow-wrap:anywhere]">{attachment.original_name}</span>
    </div>
    <AttachmentScanStatus attachment={attachment} />
    {clean && <div className="flex flex-wrap gap-2">
      {(image || audio) && !preview && <Button variant="secondary" size="sm" disabled={action.isPending} onClick={() => action.mutate("preview")}>
        {t(audio ? "conversations.media.listen" : "conversations.media.preview")}
      </Button>}
      <Button variant="secondary" size="sm" disabled={action.isPending} onClick={() => action.mutate("download")}>
        <Download size={14} aria-hidden="true" /> {t("conversations.media.download")}
      </Button>
    </div>}
    {clean && url && (audio
      ? <audio controls preload="metadata" src={url} aria-label={attachment.original_name} className="w-full min-w-0" />
      : <img src={url} alt={attachment.original_name} className="max-h-60 max-w-full rounded-control object-contain" />)}
    {action.isPending && <p role="status" className="text-xs text-platforma-subtle">{t("common.loading")}</p>}
    {action.isError && <p role="alert" className="text-xs text-platforma-text">{t("conversations.media.openFailed")}</p>}
  </div>;
}
