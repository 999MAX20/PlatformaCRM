import type { ClinicalSurgery } from "../../../api/medicalClinical";
import { Input } from "../../../components/ui/Input";
import { Select } from "../../../components/ui/Select";
import { useI18n } from "../../../lib/i18n";

const kinds = ["extraction", "operation", "implantation"] as const;
const reasons = ["periodontal", "other", "unknown"] as const;
const urgencies = ["emergency", "planned"] as const;
const maxImplants = 2_147_483_647;

export type SurgeryDraft =
  | { kind: "extraction"; reason?: typeof reasons[number] }
  | { kind: "operation"; urgency?: typeof urgencies[number] }
  | { kind: "implantation"; implant_count?: number };

export function confirmedSurgery(value?: SurgeryDraft): ClinicalSurgery | undefined {
  if (value?.kind === "extraction" && value.reason) return { kind: value.kind, reason: value.reason };
  if (value?.kind === "operation" && value.urgency) return { kind: value.kind, urgency: value.urgency };
  if (value?.kind === "implantation" && value.implant_count && Number.isInteger(value.implant_count)
      && value.implant_count > 0 && value.implant_count <= maxImplants) {
    return { kind: value.kind, implant_count: value.implant_count };
  }
  return undefined;
}

export function Form057SurgeryFields({ value, onChange }: {
  value?: SurgeryDraft; onChange: (next?: SurgeryDraft) => void;
}) {
  const { t } = useI18n();
  const pick = { value: "", label: t("medical.form057Surgery.select") };
  return <div className="space-y-3">
    <Select label={t("medical.form057Surgery.kind")} value={value?.kind ?? ""}
      options={[{ value: "", label: t("medical.form057Surgery.unspecified") },
        ...kinds.map(kind => ({ value: kind, label: t(`medical.form057Surgery.${kind}`) }))]}
      onChange={event => {
        const kind = kinds.find(entry => entry === event.target.value);
        onChange(kind ? { kind } : undefined);
      }} />
    {value?.kind === "extraction" && <Select label={t("medical.form057Surgery.reason")} value={value.reason ?? ""}
      options={[pick, ...reasons.map(reason => ({ value: reason, label: t(`medical.form057Surgery.${reason}`) }))]}
      onChange={event => onChange({ kind: value.kind, reason: reasons.find(reason => reason === event.target.value) })} />}
    {value?.kind === "operation" && <Select label={t("medical.form057Surgery.urgency")} value={value.urgency ?? ""}
      options={[pick, ...urgencies.map(urgency => ({ value: urgency, label: t(`medical.form057Surgery.${urgency}`) }))]}
      onChange={event => onChange({ kind: value.kind, urgency: urgencies.find(urgency => urgency === event.target.value) })} />}
    {value?.kind === "implantation" && <Input label={t("medical.form057Surgery.implantCount")} type="number"
      min={1} max={maxImplants} step={1} value={value.implant_count ?? ""} required
      onChange={event => onChange({ kind: value.kind, implant_count: event.target.value ? Number(event.target.value) : undefined })} />}
  </div>;
}

export function Form057SurgerySummary({ value }: { value?: ClinicalSurgery }) {
  const { t } = useI18n();
  if (!value) return null;
  const detail = value.kind === "extraction" ? t(`medical.form057Surgery.${value.reason}`)
    : value.kind === "operation" ? t(`medical.form057Surgery.${value.urgency}`)
    : t("medical.form057Surgery.implantUnits", { count: value.implant_count });
  return <span className="block text-sm text-platforma-muted">{t(`medical.form057Surgery.${value.kind}`)} · {detail}</span>;
}
