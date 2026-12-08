import { useId } from "react";

import { useI18n } from "../../../../lib/i18n";

export function WhatsAppContactConfirmation({ checked, onChange, disabled, partner = false }: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  partner?: boolean;
}) {
  const { t } = useI18n();
  const hint = useId();
  return <div className="space-y-1">
    <label className="flex min-h-11 items-center gap-3 text-sm font-medium">
      <input type="checkbox" className="platforma-focus-ring h-4 w-4 shrink-0 accent-brand-600" checked={checked}
        onChange={event => onChange(event.target.checked)} disabled={disabled} aria-describedby={hint} />
      {t("integrations.whatsapp.syncContacts")}
    </label>
    <p id={hint} className="text-sm text-platforma-subtle">
      {t("integrations.whatsapp.syncContactsHint")}
      {partner && checked ? ` ${t("integrations.whatsapp.partnerContactsHint")}` : null}
    </p>
  </div>;
}
