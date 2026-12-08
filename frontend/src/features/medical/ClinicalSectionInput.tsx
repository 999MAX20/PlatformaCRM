import { useCrmConfirm } from "../../components/actions/useCrmConfirm";
import { useEffect, useId } from "react";
import { useLocation } from "react-router";
import type { ClinicalContent, ClinicalField, ClinicalPlanAccess, ClinicalPlanBookingAccess } from "../../api/medicalClinical";
import { Textarea } from "../../components/ui/Textarea";
import { useI18n } from "../../lib/i18n";
import { ClinicalPlanSteps } from "./ClinicalPlanSteps";

export function ClinicalSectionInput({ field, content, onChange, disabled = false, readOnly = false, planAccess, bookingAccess, compact = false, visitLayout = false, label: labelOverride }: {
  compact?: boolean; visitLayout?: boolean; label?: string;
  field: ClinicalField; content: ClinicalContent; onChange: (value: ClinicalContent) => void;
  disabled?: boolean; readOnly?: boolean;
  planAccess?: ClinicalPlanAccess;
  bookingAccess?: ClinicalPlanBookingAccess;
}) {
  const confirmCrm = useCrmConfirm();
  const { t } = useI18n();
  const fallbackId = useId();
  const inputId = visitLayout ? `clinical-field-${field}` : fallbackId;
  const { hash } = useLocation();
  useEffect(() => {
    if (!visitLayout || hash !== `#${inputId}`) return;
    const input = document.getElementById(inputId);
    input?.focus({ preventScroll: true });
    input?.scrollIntoView({ block: "center" });
  }, [hash, inputId, visitLayout]);
  const label = labelOverride ?? t(`medical.clinical.${field}`);
  const reason = content.not_applicable?.[field];
  const notApplicable = reason !== undefined;
  async function toggle(checked: boolean) {
    const current = notApplicable ? reason : content[field];
    if ((current?.trim() || (field === "plan" && content.plan_steps?.length) || (field === "procedures" && content.procedure_items?.length)) && !(await confirmCrm(t("medical.clinical.replaceSection")))) return;
    const reasons = { ...content.not_applicable };
    const next: ClinicalContent = { ...content, not_applicable: reasons };
    delete next[field];
    if (field === "plan" && checked) delete next.plan_steps;
    if (field === "procedures" && checked) delete next.procedure_items;
    if (checked) reasons[field] = "";
    else {
      delete reasons[field];
      if (!Object.keys(reasons).length) delete next.not_applicable;
    }
    onChange(next);
  }
  const inputLabel = notApplicable ? t("medical.clinical.notApplicableReason", { field: label }) : label;
  const applicability = <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
      <input type="checkbox" className="platforma-focus-ring h-5 w-5 shrink-0 accent-brand-600"
        checked={notApplicable} disabled={disabled || readOnly}
        aria-label={t("medical.clinical.notApplicableFor", { field: label })}
        onChange={event => toggle(event.target.checked)} />
      {t("medical.clinical.notApplicable")}
    </label>;
  const input = <Textarea id={inputId} data-clinical-field={field} label={visitLayout ? undefined : inputLabel}
      aria-label={inputLabel}
      value={notApplicable ? reason : content[field] ?? ""} disabled={disabled} readOnly={readOnly}
      rows={visitLayout ? 1 : compact ? 2 : undefined}
      className={visitLayout ? "appointment-visit-input" : undefined}
      required={notApplicable} maxLength={notApplicable ? 2000 : 32768}
      onChange={event => onChange(notApplicable
        ? { ...content, not_applicable: { ...content.not_applicable, [field]: event.target.value } }
        : { ...content, [field]: event.target.value })} />;
  const planSteps = field === "plan" && !notApplicable ? <ClinicalPlanSteps content={content} onChange={onChange}
    disabled={disabled} readOnly={readOnly} planAccess={planAccess} bookingAccess={bookingAccess} /> : null;
  if (visitLayout) return <div className={field === "complaints" ? "appointment-complaints-field" : "space-y-2"}>
    <div className="appointment-field-heading">
      <label htmlFor={inputId} className="text-sm font-bold text-platforma-text">{inputLabel}</label>
      {applicability}
    </div>
    {input}
    {planSteps}
  </div>;

  return <div className={compact ? "appointment-clinical-field space-y-2" : "space-y-2"}>
    {input}
    <details open={!compact || notApplicable ? true : undefined}><summary hidden={!compact}>{t("appointments.actions")}</summary>
    {applicability}
    </details>
    {planSteps}
  </div>;
}
