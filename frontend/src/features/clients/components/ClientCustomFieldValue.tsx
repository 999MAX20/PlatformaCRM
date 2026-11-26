import { useState } from "react";
import { Modal } from "../../../components/ui/Modal";
import { useI18n } from "../../../lib/i18n";

export function ClientCustomFieldValue({ label, value }: { label: string; value: string }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const long = value.length > 160 || value.split(/\r?\n/).length > 3;
  return <div className="min-w-0" onClick={event => { if (open) event.stopPropagation(); }}>
    <p className={`${long ? "line-clamp-3" : ""} whitespace-pre-wrap [overflow-wrap:anywhere]`}>{value}</p>
    {long && <button type="button" className="platforma-focus-ring min-h-11 rounded text-left text-brand-700 underline underline-offset-4"
      aria-label={`${t("common.showMore")}: ${label}`} onClick={() => setOpen(true)}>{t("common.showMore")}</button>}
    {open && <Modal open title={label} onClose={() => setOpen(false)}>
      <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{value}</p>
    </Modal>}
  </div>;
}
