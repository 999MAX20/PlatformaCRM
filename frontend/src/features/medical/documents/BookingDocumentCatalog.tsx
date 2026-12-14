import { X } from "lucide-react";
import { createContext, useContext, useId, useState, type ReactNode } from "react";
import { useI18n } from "../../../lib/i18n";

export const BookingDocumentSection = createContext<"visit" | "templates" | "system">("visit");
type Option = { version_id: number; title: string; revision?: number };

export function BookingTemplateOptions<T extends Option>({ rows, value, onChange, disabled, filtered, nextPage }: {
  rows: T[]; value?: T; onChange?: (row?: T) => void; disabled: boolean; filtered?: boolean; nextPage?: ReactNode;
}) {
  const { t } = useI18n();
  const name = useId();
  const expanded = useContext(BookingDocumentSection) === "templates";
  const [limit, setLimit] = useState(6);
  return <>
    {rows.slice(0, expanded ? limit : 3).map(row =>
      <label className="bd-template" key={row.version_id}>
        <input type="radio" name={name} value={row.version_id} disabled={disabled || !onChange}
          checked={value?.version_id === row.version_id} onChange={() => onChange?.(row)} />
        <span title={row.revision ? t("medical.templates.version", { revision: row.revision }) : undefined}>{row.title}</span>
      </label>)}
    {!rows.length && <p className="bd-empty" role="status">{t(filtered ? "medical.templates.noMatches" : "medical.documents.noTemplates")}</p>}
    {expanded && (rows.length > limit ? <button type="button" className="bd-button" onClick={() => setLimit(limit + 6)}>
      {t("medical.templates.more")}
    </button> : nextPage)}
    {value && <div className="bd-choice"><small>{t("medical.booking.docs.selected", { title: value.title })}
      {value.revision && <> · {t("medical.templates.version", { revision: value.revision })}</>}</small>
      <button type="button" disabled={disabled} aria-label={t("medical.booking.docs.clear")} onClick={() => onChange?.()}>
        <X size={15} aria-hidden />
      </button>
    </div>}
  </>;
}
