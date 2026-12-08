import type { ClientMergeDryRun } from "../../../api/clients";
import { Button } from "../../../components/ui/Button";
import { Modal } from "../../../components/ui/Modal";
import { StatusNotice } from "../../../components/ui/StatusNotice";
import { useI18n } from "../../../lib/i18n";

const linkedDataLabels: Record<keyof ClientMergeDryRun["transferred"], string> = {
  visit_plans: "plans.title",
  payments: "payments.title",
  appointments: "clients.pageVisits",
  leads: "nav.leads",
  deals: "nav.deals",
  conversations: "clients.metricDialogs",
  bot_conversations: "bots.dialogs",
  tasks: "nav.tasks",
  notes: "clients.notes",
  activity_events: "clients.card.activity",
  analytics_events: "nav.analytics",
  notifications: "header.notifications",
  tags: "clients.tags",
  attachments: "clients.pageCrmAttachments",
  custom_field_values: "settings.customFieldsEyebrow",
};

export function ClientMergePreviewDialog({ preview, targetName, pending, onCancel, onConfirm }: {
  preview: ClientMergeDryRun | null;
  targetName: string;
  pending: boolean;
  onCancel: () => void;
  onConfirm: (preview: ClientMergeDryRun) => void;
}) {
  const { t } = useI18n();
  return <Modal title={t("clients.mergePreviewTitle")} open={!!preview} onClose={() => { if (!pending) onCancel(); }}>
    {preview && <div className="space-y-4">
      <StatusNotice tone="warning" title={t("clients.mergePreviewWarning")} />
      <div className="space-y-1 break-words rounded-card border border-platforma-border bg-surface-card p-4">
        <p className="font-semibold">{t("clients.mergeTarget", { name: targetName })}</p>
        <p>{t("clients.mergeDuplicate", { name: preview.duplicate.full_name })}</p>
      </div>
      <dl className="grid gap-2 sm:grid-cols-2">
        {(Object.keys(linkedDataLabels) as Array<keyof typeof linkedDataLabels>).filter(key => preview.transferred[key] > 0).map(key => (
          <div key={key} className="flex items-center justify-between gap-3 rounded-control bg-surface-muted px-3 py-2 text-sm">
            <dt>{t(linkedDataLabels[key])}</dt><dd className="font-bold">{preview.transferred[key]}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" disabled={pending} onClick={onCancel}>{t("common.cancel")}</Button>
        <Button type="button" variant="danger" isLoading={pending} onClick={() => onConfirm(preview)}>{t("clients.mergeConfirm")}</Button>
      </div>
    </div>}
  </Modal>;
}
