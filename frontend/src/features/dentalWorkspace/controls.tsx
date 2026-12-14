import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { useId, type ReactNode } from "react";
import { useI18n } from "../../lib/i18n";
import { Icon } from "./elements";

type Input = {
  label: string; value: string; onChange: (value: string) => void;
  options?: (readonly [string | number, string])[]; rows?: number; type?: string;
  id?: string; name?: string; error?: string; hint?: ReactNode;
  wide?: boolean; hide?: boolean; disabled?: boolean; readOnly?: boolean; required?: boolean;
  autoComplete?: string; placeholder?: string; maxLength?: number; min?: string; max?: string;
  inputMode?: "numeric" | "text" | "tel" | "decimal"; pattern?: string;
};
export function Field({ label, value, onChange, options, rows, type = "text", id, error, hint, wide, hide, ...props }: Input) {
  const generated = useId();
  const name = id || generated;
  const common = {
    ...props, value, id: name, "aria-invalid": error ? true : undefined, "aria-label": hide ? label : undefined,
    "aria-describedby": hint || error ? name + "-info" : undefined,
    onChange: (event: { currentTarget: { value: string } }) => onChange(event.currentTarget.value),
  };
  return <label className={"inputbox" + (wide ? " wide" : "")}>
    {!hide && <span>{label}{props.required && <span className="req" aria-hidden> *</span>}</span>}
    {options ? <span className="selectbox"><select {...common}>
      {options.map(([key, text]) => <option key={key} value={key}>{text}</option>)}</select><ChevronDown size={16} aria-hidden /></span>
      : rows ? <textarea {...common} rows={rows} /> : <input {...common} type={type} />}
    {(error || hint) && <small className={error ? "warn-text" : undefined} id={name + "-info"}>{error || hint}</small>}
  </label>;
}

export function Pager({ label, page, per, total, move, resize }: {
  label: string; page: number; per: number; total: number; move: (value: number) => void; resize?: (size: number) => void;
}) {
  const { t } = useI18n();
  const max = Math.max(1, Math.ceil(total / per));
  return <div className="pager">
    <small>{label}</small>
    <div className="flex">
      {max > 1 && <>
        <Icon label={t("pagination.previous")} icon={ChevronLeft} disabled={page <= 1} onClick={() => move(page - 1)} />
        <span>{t("dental.page.pageOf", { current: page, max })}</span>
        <Icon label={t("pagination.next")} icon={ChevronRight} disabled={page >= max} onClick={() => move(page + 1)} />
      </>}
      {resize && <Field hide label={t("dental.page.pageSize")} value={String(per)}
        options={[10, 20, 50, 100].map(size => [size, String(size)])} onChange={size => resize(Number(size))} />}
    </div>
  </div>;
}
