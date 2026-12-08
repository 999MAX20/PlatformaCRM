import { form058ChildGroups } from "../../../api/medicalClinical";
import type { ClinicalContent, Form058ChildExam } from "../../../api/medicalClinical";
import { Textarea } from "../../../components/ui/Textarea";
import { useI18n } from "../../../lib/i18n";

export function Form058ChildExamFields({ content, disabled, onChange }: {
  content: ClinicalContent;
  disabled?: boolean;
  onChange?: (content: ClinicalContent) => void;
}) {
  const { t } = useI18n();
  const exam = content.form_058_child_exam;
  if (!onChange && !exam) return null;

  function update(field: keyof Form058ChildExam, value: string) {
    const fields = { ...exam };
    if (value.trim()) fields[field] = value;
    else delete fields[field];
    const next = { ...content };
    if (Object.keys(fields).length) next.form_058_child_exam = fields;
    else delete next.form_058_child_exam;
    onChange?.(next);
  }

  return (
    <details className="space-y-4 rounded-card border border-platforma-border bg-surface-card p-4"
      data-testid="form-058-child-exam">
      <summary className="cursor-pointer font-semibold">{t("medical.form058.child.title")}</summary>
      {Object.entries(form058ChildGroups).map(([group, fields]) => {
        const visible = onChange ? fields : fields.filter(([field]) => exam?.[field]);
        if (!visible.length) return null;
        return (
          <fieldset key={group} disabled={disabled} className="min-w-0 space-y-3">
            <legend className="text-sm font-semibold">{t(`medical.form058.child.group.${group}`)}</legend>
            <div className="grid gap-3 md:grid-cols-2">
              {visible.map(([field, number]) => {
                const label = `${number}. ${t(`medical.form058.child.field.${field}`)}`;
                return onChange
                  ? <Textarea key={field} label={label} rows={2} maxLength={2000}
                      value={exam?.[field] ?? ""} onChange={event => update(field, event.target.value)} />
                  : <dl key={field} className="min-w-0 text-sm">
                      <dt className="font-medium">{label}</dt>
                      <dd className="whitespace-pre-wrap break-words">{exam?.[field]}</dd>
                    </dl>;
              })}
            </div>
          </fieldset>
        );
      })}
    </details>
  );
}
