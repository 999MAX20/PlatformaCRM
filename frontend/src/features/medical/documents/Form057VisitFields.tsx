import type { ClinicalContent } from "../../../api/medicalClinical";
import { Select } from "../../../components/ui/Select";
import { useI18n } from "../../../lib/i18n";

const fields = {
  kind: ["primary", "repeat"],
  benefit: ["other_group", "no_other_group"],
} as const;

type Visit = NonNullable<ClinicalContent["form_057_visit"]>;

export function Form057VisitFields({ content, disabled, onChange }: {
  content: ClinicalContent; disabled?: boolean; onChange?: (content: ClinicalContent) => void;
}) {
  const { t } = useI18n();
  const visit = content.form_057_visit;
  if (!visit && !onChange) return null;

  function field<Key extends keyof Visit>(key: Key, choices: readonly NonNullable<Visit[Key]>[]) {
    const label = t(`medical.form057Visit.field.${key}`);
    const value = visit?.[key];
    return onChange ? <Select label={label} value={value ?? ""} disabled={disabled}
      options={[{ value: "", label: t("medical.form057Visit.unconfirmed") },
        ...choices.map(choice => ({ value: choice, label: t(`medical.form057Visit.choice.${choice}`) }))]}
      onChange={event => {
        const next = { ...visit };
        const selected = choices.find(choice => choice === event.target.value);
        if (selected) next[key] = selected;
        else delete next[key];
        const updated = { ...content };
        if (Object.keys(next).length) updated.form_057_visit = next;
        else delete updated.form_057_visit;
        onChange(updated);
      }} /> : <div><dt className="text-platforma-muted">{label}</dt>
      <dd>{value ? t(`medical.form057Visit.choice.${value}`) : t("medical.form057Visit.unconfirmed")}</dd></div>;
  }

  return <fieldset className="space-y-2 rounded-md border border-platforma-border px-3 pb-3">
    <legend className="px-1 text-sm font-semibold">{t("medical.form057Visit.title")}</legend>
    {onChange && <p className="text-sm text-platforma-muted">{t("medical.form057Visit.help")}</p>}
    {onChange
      ? <div className="grid gap-3 sm:grid-cols-2">{field("kind", fields.kind)}{field("benefit", fields.benefit)}</div>
      : <dl className="grid gap-3 text-sm sm:grid-cols-2">{field("kind", fields.kind)}{field("benefit", fields.benefit)}</dl>}
  </fieldset>;
}
