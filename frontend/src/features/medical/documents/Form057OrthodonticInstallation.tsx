import { orthodonticInstallationKinds, type OrthodonticInstallation } from "../../../api/medicalClinical";
import { Input } from "../../../components/ui/Input";
import { Select } from "../../../components/ui/Select";
import { useI18n } from "../../../lib/i18n";

const subtypes = ["yes", "no", "unknown"] as const;
const maxQuantity = 2_147_483_647;
const prefix = "medical.form057OrthoWork";

export type InstallationDraft = Omit<OrthodonticInstallation, "quantity"> & { quantity?: number };

function isProsthesis(kind: InstallationDraft["kind"]) {
  return kind === "fixed_prosthesis" || kind === "removable_prosthesis";
}

export function confirmedInstallation(value?: InstallationDraft): OrthodonticInstallation | undefined {
  if (!value?.quantity || !Number.isInteger(value.quantity) || value.quantity < 1 || value.quantity > maxQuantity) return;
  if (isProsthesis(value.kind) && !value.orthopedic) return;
  return { ...value, quantity: value.quantity };
}

export function Form057OrthodonticInstallation({ value, onChange }: {
  value?: InstallationDraft;
  onChange: (value?: InstallationDraft) => void;
}) {
  const { t } = useI18n();
  const placeholder = { value: "", label: t(`${prefix}.unclassified`) };
  return <div className="space-y-3">
    <Select label={t(`${prefix}.type`)} value={value?.kind ?? ""}
      options={[placeholder, ...orthodonticInstallationKinds.map(kind => ({ value: kind, label: t(`${prefix}.kind.${kind}`) }))]}
      onChange={event => {
        const kind = orthodonticInstallationKinds.find(option => option === event.target.value);
        if (kind === value?.kind) return;
        onChange(kind ? { kind, quantity: value?.quantity } : undefined);
      }} />
    {value && <>
      {!isProsthesis(value.kind) && value.kind !== "combined" &&
        <p className="text-sm text-platforma-muted">{t(`${prefix}.intraoral`)}</p>}
      <Input label={t(`${prefix}.quantity`)} type="number" min={1} max={maxQuantity} step={1}
        value={value.quantity ?? ""} required
        onChange={event => onChange({ ...value, quantity: event.target.value ? Number(event.target.value) : undefined })} />
      {isProsthesis(value.kind) && <Select label={t(`${prefix}.orthopedic`)} value={value.orthopedic ?? ""}
        options={[{ value: "", label: t(`${prefix}.choose`) },
          ...subtypes.map(option => ({ value: option, label: t(`${prefix}.subtype.${option}`) }))]}
        onChange={event => onChange({ ...value, orthopedic: subtypes.find(option => option === event.target.value) })} />}
    </>}
  </div>;
}

export function Form057InstallationSummary({ value }: { value?: OrthodonticInstallation }) {
  const { t } = useI18n();
  if (!value) return null;
  return <span className="block text-sm text-platforma-muted">
    {t(`${prefix}.kind.${value.kind}`)} · {t(`${prefix}.units`, { count: value.quantity })}
    {value.orthopedic && ` · ${t(`${prefix}.subtype.${value.orthopedic}`)}`}
  </span>;
}
