import { form057Residences, type ClinicalContent, type Form057Orthodontics } from "../../../api/medicalClinical";
import { Select } from "../../../components/ui/Select";
import { Switch } from "../../../components/ui/Switch";
import { useI18n } from "../../../lib/i18n";
import { Form057OrthodonticCompletion } from "./Form057OrthodonticCompletion";

export function Form057OrthodonticFields({ content, disabled, onChange }: {
  content: ClinicalContent;
  disabled?: boolean;
  onChange?: (content: ClinicalContent) => void;
}) {
  const { t } = useI18n();
  const data = content.form_057_orthodontics;
  if (!data && !onChange) return null;

  function update(orthodontics?: Form057Orthodontics) {
    const next = { ...content };
    if (orthodontics) next.form_057_orthodontics = orthodontics;
    else delete next.form_057_orthodontics;
    onChange?.(next);
  }

  const visitLabel = t("medical.form057Ortho.visit");
  const enrollmentLabel = t("medical.form057Ortho.enroll");
  const hasInstallations = content.procedure_items?.some(item => item.orthodontic_installation);
  return <fieldset className="min-w-0 space-y-3 rounded-md border border-platforma-border px-3 pb-3">
    <legend className="px-1 text-sm font-semibold">{t("medical.form057Ortho.editor")}</legend>
    {onChange && <div className="flex items-center justify-between gap-3 text-sm">
      <span>{visitLabel}</span><Switch checked={!!data} label={visitLabel} disabled={disabled || hasInstallations || !!data?.completion}
        onChange={checked => update(checked ? { residence: "unknown" } : undefined)} />
    </div>}
    {data && (onChange ? <>
      <p className="text-sm text-platforma-muted">
        {t(data.completion ? "medical.form057OrthoCompletion.keepVisit"
          : hasInstallations ? "medical.form057OrthoWork.keepVisit" : "medical.form057OrthoWork.hint")}
      </p>
      <Select label={t("medical.form057Ortho.residence")} value={data.residence} disabled={disabled}
        options={form057Residences.map(value => ({ value, label: t(`medical.form057Ortho.residence.${value}`) }))}
        onChange={event => {
          const residence = form057Residences.find(value => value === event.target.value);
          if (residence) update({ ...data, residence });
        }} />
      <div className="flex items-center justify-between gap-3 text-sm">
        <div><p>{enrollmentLabel}</p><p className="text-platforma-muted">{t("medical.form057Ortho.enrollHelp")}</p></div>
        <Switch checked={!!data.enroll} label={enrollmentLabel} disabled={disabled}
          onChange={checked => {
            const next = { ...data };
            if (checked) next.enroll = true;
            else delete next.enroll;
            update(next);
          }} />
      </div>
    </> : <div className="space-y-1 text-sm">
      <p>{t("medical.form057Ortho.residence")}. {t(`medical.form057Ortho.residence.${data.residence}`)}</p>
      {data.enroll && <p>{enrollmentLabel}</p>}
    </div>)}
    {data && <Form057OrthodonticCompletion value={data.completion} disabled={disabled}
      onChange={onChange ? value => {
        const next = { ...data };
        if (value) next.completion = value;
        else delete next.completion;
        update(next);
      } : undefined} />}
  </fieldset>;
}
