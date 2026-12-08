import { bridgeMaterials, implantCrownMaterials, prostheticFunding, prostheticPlacementKinds, prostheticResidences, removableAppliances,
  type BridgeMaterial, type ClinicalContent, type Form057Prosthetics, type ProstheticPlacement, type ProstheticReceipt } from "../../../api/medicalClinical";
import { Select } from "../../../components/ui/Select";
import { Switch } from "../../../components/ui/Switch";
import { Textarea } from "../../../components/ui/Textarea";
import { useI18n } from "../../../lib/i18n";

export function Form057ProstheticFields({ content, disabled, onChange }: {
  content: ClinicalContent;
  disabled?: boolean;
  onChange?: (content: ClinicalContent) => void;
}) {
  const { t } = useI18n();
  const data = content.form_057_prosthetics;
  if (!data && !onChange) return null;

  function update(profile?: Form057Prosthetics) {
    const next = { ...content };
    if (profile) next.form_057_prosthetics = profile;
    else delete next.form_057_prosthetics;
    onChange?.(next);
  }

  const visitLabel = t("medical.form057Prosthetics.visit");
  const residenceLabel = t("medical.form057Prosthetics.residence");
  const hasPlacements = content.procedure_items?.some(item => item.prosthetic_placement);
  return <fieldset className="min-w-0 space-y-3 rounded-md border border-platforma-border px-3 pb-3">
    <legend className="px-1 text-sm font-semibold">{t("medical.form057Prosthetics.editor")}</legend>
    {onChange && <div className="flex items-center justify-between gap-3 text-sm">
      <span>{visitLabel}</span>
      <Switch checked={!!data} label={visitLabel} disabled={disabled || hasPlacements}
        onChange={checked => update(checked ? { residence: "unknown" } : undefined)} />
    </div>}
    {onChange && hasPlacements && <p className="text-sm text-platforma-muted">{t("medical.form057Prosthetics.keepVisit")}</p>}
    {data && (onChange ? <Select label={residenceLabel} value={data.residence} disabled={disabled}
      options={prostheticResidences.map(value => ({ value, label: t(`medical.form057Prosthetics.residence.${value}`) }))}
      onChange={event => {
        const residence = prostheticResidences.find(value => value === event.target.value);
        if (residence) update({ residence });
      }} /> : <p className="text-sm">
      {residenceLabel}. {t(`medical.form057Prosthetics.residence.${data.residence}`)}
    </p>)}
  </fieldset>;
}

export function bridgeUnits(teeth: number[], previous: { tooth: number; material: BridgeMaterial }[] = []) {
  return teeth.map(tooth => previous.find(unit => unit.tooth === tooth) ?? { tooth, material: "unknown" as const });
}

export function Form057ProstheticPlacement({ value, teeth, onChange }: {
  value?: ProstheticPlacement;
  teeth: number[];
  onChange: (value?: ProstheticPlacement) => void;
}) {
  const { t } = useI18n();
  const materialLabel = (material: BridgeMaterial) => t(`medical.form057ImplantBridge.material.${material}`);
  const hint = value?.kind === "bridge" ? "medical.form057ImplantBridge.bridgeHelp"
    : value?.kind === "implant_crown" ? "medical.form057ImplantBridge.crownHelp"
    : value?.kind === "removable" ? "medical.form057Delivery.removableHelp"
    : value?.kind === "post_tooth" ? "medical.form057Delivery.postHelp" : "medical.form057Prosthetics.placementHelp";
  return <div className="space-y-2">
    <Select label={t("medical.form057Prosthetics.placement")} value={value?.kind ?? ""}
      options={[{ value: "", label: t("medical.form057Prosthetics.unspecified") },
        ...prostheticPlacementKinds.map(kind => ({ value: kind, label: t(`medical.form057Prosthetics.kind.${kind}`) }))]}
      onChange={event => {
        const kind = prostheticPlacementKinds.find(value => value === event.target.value);
        if (kind === "implant_crown") onChange({ kind, material: "unknown" });
        else if (kind === "bridge") onChange({ kind, units: bridgeUnits(teeth) });
        else if (kind === "removable") onChange({ kind, receipt: { funding: "unknown" } });
        else onChange(kind ? { kind } : undefined);
      }} />
    {value && <p className="text-sm text-platforma-muted">{t(hint)}</p>}
    {value?.kind === "implant_crown" && <Select label={t("medical.form057ImplantBridge.crownMaterial")}
      value={value.material} options={implantCrownMaterials.map(material => ({ value: material, label: materialLabel(material) }))}
      onChange={event => {
        const material = implantCrownMaterials.find(option => option === event.target.value);
        if (material) onChange({ ...value, material });
      }} />}
    {value?.kind === "bridge" && value.units.length > 0 && <div className="grid gap-2 sm:grid-cols-2">
      {value.units.map(unit => <Select key={unit.tooth} label={t("medical.form057ImplantBridge.unit", { tooth: unit.tooth })}
        value={unit.material} options={bridgeMaterials.map(material => ({ value: material, label: materialLabel(material) }))}
        onChange={event => {
          const material = bridgeMaterials.find(option => option === event.target.value);
          if (material) onChange({ ...value, units: value.units.map(candidate =>
            candidate.tooth === unit.tooth ? { ...candidate, material } : candidate) });
        }} />)}
    </div>}
    {value?.kind === "removable" && <Select label={t("medical.form057Delivery.appliance")} value={value.appliance ?? ""}
      options={[{ value: "", label: t("medical.form057Delivery.selectAppliance") }, ...removableAppliances.map(appliance => ({
        value: appliance, label: t(`medical.form057Delivery.appliance.${appliance}`),
      }))]}
      onChange={event => onChange({ ...value, appliance: removableAppliances.find(option => option === event.target.value) })} />}
    {value && value.kind !== "veneer" && <ProstheticReceiptFields value={value.receipt} required={value.kind === "removable"}
      onChange={receipt => onChange({ ...value, receipt })} />}
  </div>;
}

function ProstheticReceiptFields({ value, required, onChange }: {
  value?: ProstheticReceipt; required: boolean; onChange: (value?: ProstheticReceipt) => void;
}) {
  const { t } = useI18n();
  return <div className="space-y-2">
    <Select label={t("medical.form057Delivery.funding")} value={value?.funding ?? ""}
      options={[...(required ? [] : [{ value: "", label: t("medical.form057Delivery.noReceipt") }]),
        ...prostheticFunding.map(funding => ({ value: funding, label: t(`medical.form057Delivery.funding.${funding}`) }))]}
      onChange={event => {
        const funding = prostheticFunding.find(option => option === event.target.value);
        if (funding === "free") onChange({ funding, basis: value?.funding === "free" ? value.basis : "" });
        else onChange(funding ? { funding } : undefined);
      }} />
    {!required && value && <p className="text-sm text-platforma-muted">{t("medical.form057Delivery.qualification")}</p>}
    {value?.funding === "free" && <Textarea label={t("medical.form057Delivery.basis")} value={value.basis} maxLength={500} rows={2} required
      onChange={event => onChange({ ...value, basis: event.target.value })} />}
  </div>;
}

export function Form057ProstheticPlacementSummary({ value }: { value?: ProstheticPlacement }) {
  const { t } = useI18n();
  if (!value) return null;
  return <span className="block text-sm text-platforma-muted">
    {t(`medical.form057Prosthetics.kind.${value.kind}`)}
    {value.kind === "implant_crown" && <> · {t(`medical.form057ImplantBridge.material.${value.material}`)}</>}
    {value.kind === "bridge" && <span className="block">
      {value.units.map(unit => `${unit.tooth} · ${t(`medical.form057ImplantBridge.material.${unit.material}`)}`).join(" / ")}
    </span>}
    {value.kind === "removable" && value.appliance && <> · {t(`medical.form057Delivery.appliance.${value.appliance}`)}</>}
    {value.receipt && <span className="block">{t(`medical.form057Delivery.funding.${value.receipt.funding}`)}</span>}
  </span>;
}
