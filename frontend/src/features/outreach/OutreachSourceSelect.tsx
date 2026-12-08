import { Select } from "../../components/ui/Select";
import { useI18n } from "../../lib/i18n";
import { clientSourceOptions } from "../clients/utils";

export function OutreachSourceSelect({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const { t } = useI18n();
  return <Select portal label={t("clients.source")} value={value}
    options={clientSourceOptions.filter(({ value }) => value !== "landing")
      .map(option => ({ value: option.value, label: t(option.label) }))}
    onChange={event => onChange(event.target.value)} />;
}
