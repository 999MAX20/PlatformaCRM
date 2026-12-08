import type { WorkspaceContact, WorkspaceMessagePreview } from "../../api/outreach";
import { MessageTemplatePreviewText } from "../../components/forms/MessageTemplateControls";
import { Card, CardBody, CardHeader } from "../../components/ui/Card";
import { Select } from "../../components/ui/Select";
import { LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";

export function OutreachMessagePreview({ preview, eligible, recipient, onRecipient, loading }:
  { preview?: WorkspaceMessagePreview; eligible: WorkspaceContact[]; recipient: number | null;
    onRecipient: (id: number) => void; loading: boolean }) {
  const { t } = useI18n();
  return <Card variant="outlined" padding="md" className="min-w-0 space-y-3">
    <h3 className="text-sm font-bold">{t("settings.redesign.preview")}</h3>
    {eligible.length > 0 ? <Select label={t("outreach.workspace.previewRecipient")} value={recipient ?? ""}
      options={eligible.map(({ id, name, whatsapp_tail }) => ({ value: id, label: `${name || t("outreach.workspace.unnamedRecipient")} · •••• ${whatsapp_tail}` }))}
      onChange={(event) => onRecipient(Number(event.target.value))} /> : null}
    <div aria-live="polite" aria-busy={loading} className="min-w-0">
      {loading ? <LoadingState /> : <MessageTemplatePreviewText testId="campaign-message-preview">
        {preview?.message || (eligible.length ? "—" : t("outreach.workspace.previewNoRecipient"))}
      </MessageTemplatePreviewText>}
    </div>
  </Card>;
}

export function OutreachMessageReview({ preview }: { preview?: WorkspaceMessagePreview }) {
  const { t } = useI18n();
  return <Card variant="outlined" className="min-w-0">
    <CardHeader><h3 className="font-semibold">{t("outreach.workspace.deliveryDetails")}</h3></CardHeader>
    <CardBody className="space-y-4">
      <dl className="grid grid-cols-2 gap-3 text-sm xl:grid-cols-4">
        <div><dt className="text-platforma-subtle">{t("outreach.workspace.sender")}</dt>
          <dd className="font-semibold">{preview?.sender?.number ? <bdi dir="ltr">{preview.sender.number}</bdi> : "—"}</dd></div>
        <div><dt className="text-platforma-subtle">{t("outreach.whatsappTemplate")}</dt>
          <dd className="break-words font-semibold">{preview?.template?.name || "—"}</dd></div>
        <div><dt className="text-platforma-subtle">{t("outreach.workspace.templateCode")}</dt>
          <dd className="break-all">{preview?.template?.code || "—"}</dd></div>
        <div><dt className="text-platforma-subtle">{t("outreach.workspace.templateLanguage")}</dt>
          <dd>{preview?.template?.language || "—"}</dd></div>
      </dl>
      {preview && (preview.blockers.length ? <ul role="status" className="space-y-1 rounded-control bg-surface-muted p-3 text-sm">
        {preview.blockers.map((code) => <li key={code}>{t(`outreach.workspace.review.${code}`)}</li>)}
      </ul> : <p role="status" className="rounded-control bg-brand-50 px-3 py-2 text-sm">{t("outreach.workspace.reviewReady")}</p>)}
    </CardBody>
  </Card>;
}
