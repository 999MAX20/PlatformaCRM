import { useEffect, useState } from "react";
import { clinicalFields, type ClinicalContent, type ClinicalField } from "../../api/medicalClinical";
import { useI18n } from "../../lib/i18n";
import { Field } from "./controls";
import { Button, Row, Sheet } from "./elements";

export const completionFields: ClinicalField[] = [
  "complaints", "anamnesis", "allergies", "contraindications", "examination", "diagnosis", "procedures", "plan", "epicrisis",
];
export const inlineFields: ClinicalField[] = ["complaints", "diagnosis", "plan", "recommendations", "epicrisis"];

export function provisionalGaps(content: ClinicalContent) {
  // Help with edits that haven't reached the server. Only the readiness API can authorize completion.
  return completionFields.filter(field => {
    if (content[field]?.trim() || content.not_applicable?.[field]?.trim()) return false;
    if (field === "procedures" && content.procedure_items?.length) return false;
    if (field === "plan" && content.plan_steps?.some(step => step.description.trim() || step.visit_step)) return false;
    return true;
  });
}

export function examLabel(field: ClinicalField) {
  switch (field) {
    case "examination": return "dental.page.objective";
    case "diagnosis": return "dental.page.examDiagnosis";
    case "plan": return "dental.page.examPlan";
    default: return "medical.clinical." + field;
  }
}

type Props = {
  content: ClinicalContent; change: (value: ClinicalContent) => void;
  readOnly: boolean; disabled: boolean;
};

export function InlineField({ field, content, change, expand, readOnly, disabled }: Props & {
  field: ClinicalField; expand: (value: ClinicalField) => void;
}) {
  const { t } = useI18n();
  const reason = content.not_applicable?.[field];
  const label = t(examLabel(field));
  return reason !== undefined
    ? <Row label={label} detail={t("medical.clinical.notApplicable") + ". " + reason}
        onClick={disabled ? undefined : () => expand(field)} />
    : <Field label={label} id={"clinical-field-" + field} data-clinical-field={field}
        value={content[field] ?? ""} rows={2} maxLength={32768} readOnly={readOnly} disabled={disabled}
        onChange={value => change({ ...content, [field]: value })} />;
}

export function ExamFields({ content, change, close, focus, readOnly, disabled, visit }: Props & {
  close: () => void; focus: ClinicalField; visit: number;
}) {
  const { t } = useI18n();
  const [working, set] = useState(content);
  const [replacement, setReplacement] = useState<ClinicalField>();
  const [error, setError] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => document.getElementById("detail-" + focus)?.focus());
    return () => cancelAnimationFrame(id);
  }, [focus]);

  function apply() {
    if (disabled || readOnly) return;
    const missing = clinicalFields.find(key => working.not_applicable?.[key] !== undefined && !working.not_applicable[key]?.trim());
    if (missing) {
      setError(true);
      document.getElementById("detail-" + missing)?.focus();
      return;
    }
    change(working);
    close();
  }
  function toggle(key: ClinicalField, checked: boolean, confirmed = false) {
    if (disabled || readOnly) return;
    const items = key === "procedures" ? working.procedure_items : key === "plan" ? working.plan_steps : undefined;
    if (!confirmed && ((working.not_applicable?.[key] ?? working[key])?.trim() || items?.length)) {
      setReplacement(key);
      return;
    }
    setReplacement(undefined);
    const reasons = { ...working.not_applicable };
    const next = { ...working };
    if (checked) {
      delete next[key];
      if (key === "procedures") delete next.procedure_items;
      if (key === "plan") delete next.plan_steps;
      reasons[key] = "";
    } else {
      delete reasons[key];
    }
    if (Object.keys(reasons).length) next.not_applicable = reasons;
    else delete next.not_applicable;
    set(next);
  }

  return <Sheet title={t("dental.page.examFields")} kind="wide-sheet" pending={disabled} onClose={close}
    desc={readOnly ? t("medical.clinical.readOnly") : t("dental.page.examFor", { id: visit })}
    footer={<><Button onClick={close} disabled={disabled}>{t(readOnly ? "common.close" : "common.cancel")}</Button>
      {!readOnly && <Button kind="primary" onClick={apply} disabled={disabled}>{t("dental.page.apply")}</Button>}</>}>
    {error && <p role="alert" className="warn-text">{t("dental.page.examBadReason")}</p>}
    <div className="form-grid">
      {clinicalFields.map(key => {
        const label = t(examLabel(key));
        const na = working.not_applicable?.[key];
        const unavailable = na !== undefined;
        return <div key={key} className="detail-field">
          <Field id={"detail-" + key} data-clinical-field={key} rows={2} disabled={disabled} readOnly={readOnly}
            label={unavailable ? t("medical.clinical.notApplicableReason", { field: label }) : label}
            required={unavailable} maxLength={unavailable ? 2000 : 32768} value={na ?? working[key] ?? ""}
            onChange={value => set(unavailable ? { ...working, not_applicable: { ...working.not_applicable, [key]: value } }
              : { ...working, [key]: value })} />
          {!readOnly && <label className="tick">
            <input type="checkbox" checked={unavailable} disabled={disabled}
              aria-label={t("medical.clinical.notApplicableFor", { field: label })} onChange={event => toggle(key, event.target.checked)} />
            {t("medical.clinical.notApplicable")}
          </label>}
        </div>;
      })}
    </div>
    {replacement && <Sheet title={t(examLabel(replacement))} onClose={() => setReplacement(undefined)}
      footer={<><Button onClick={() => setReplacement(undefined)}>{t("common.cancel")}</Button>
        <Button kind="primary" disabled={disabled || readOnly}
          onClick={() => toggle(replacement, working.not_applicable?.[replacement] === undefined, true)}>
          {t("actions.confirm")}
        </Button></>}>
      <p>{t("medical.clinical.replaceSection")}</p>
    </Sheet>}
  </Sheet>;
}
