import type { BookingProfile } from "../../types";
import { useI18n } from "../../lib/i18n";
import { Input } from "../ui/Input";
import { Select } from "../ui/Select";
import { BookingCatalogPicker } from "./BookingCatalogPicker";
import { ClientPicker } from "./ClientPicker";

export const bookingColorKeys = ["blue", "green", "orange", "purple"] as const;

export function BookingPatientStatus({ business, value, onChange, disabled }: {
  business: number; value: string; onChange?: (value: string) => void; disabled?: boolean;
}) {
  const { t } = useI18n();
  const label = t("medical.booking.patientStatus");
  return onChange ? <BookingCatalogPicker business={business} kind="status" label={label} value={value}
    onChange={onChange} disabled={disabled} /> : <Input label={label} value={value || t("medical.booking.unspecified")} readOnly />;
}

export function BookingLinksFields({ business, patientId, value, curators, onChange, disabled }: {
  business: number; patientId?: number | null; value: BookingProfile; curators?: Array<{ id: number; name: string }>;
  onChange?: (changes: BookingProfile) => void; disabled?: boolean;
}) {
  const { t } = useI18n();
  const unspecified = t("medical.booking.unspecified");
  const colorLabel = value.color ? t(`medical.booking.color.${value.color}`) : t("medical.booking.color.status");
  const curatorOptions = [...(curators || [])];
  if (value.curator && !curatorOptions.some(row => row.id === value.curator)) {
    curatorOptions.push({ id: value.curator, name: value.curator_name || unspecified });
  }
  return onChange ? <>
    <BookingCatalogPicker business={business} kind="referrer" label={t("medical.booking.referrerName")}
      value={value.referrer || ""} onChange={referrer => onChange({ referrer })} disabled={disabled} />
    <Select portal label={t("medical.booking.curator")} value={value.curator ?? ""} disabled={disabled || !curators}
      options={[{ value: "", label: unspecified }, ...curatorOptions.map(row => ({ value: row.id, label: row.name }))]}
      onChange={event => onChange({ curator: Number(event.target.value) || null, curator_name: "" })} />
    <div className="bk-inviter grid min-w-0 grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] items-start gap-2">
      <ClientPicker businessId={business} label={t("medical.booking.invitedBy")} placeholder={t("medical.booking.unspecified")} value={value.inviter ? String(value.inviter) : ""}
        excludeId={patientId ?? undefined} disabled={disabled} onChange={id => onChange({ inviter: Number(id) || null, inviter_name: "" })} />
      <Select portal label={t("medical.booking.color")} value={value.color || ""} disabled={disabled}
        options={[{ value: "", label: t("medical.booking.color.status") }, ...bookingColorKeys.map(color => ({
          value: color, label: t(`medical.booking.color.${color}`),
        }))]} onChange={event => onChange({ color: event.target.value as BookingProfile["color"] })} />
    </div>
  </> : <>
    <Input label={t("medical.booking.referrerName")} value={value.referrer || unspecified} readOnly />
    <Input label={t("medical.booking.curator")} value={value.curator_name || unspecified} readOnly />
    <div className="grid min-w-0 grid-cols-2 gap-2">
      <Input label={t("medical.booking.invitedBy")} value={value.inviter_name || unspecified} readOnly />
      <Input label={t("medical.booking.color")} value={colorLabel} readOnly />
    </div>
  </>;
}
