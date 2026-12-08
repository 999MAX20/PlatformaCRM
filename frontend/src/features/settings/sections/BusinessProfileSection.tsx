import { useState } from "react";
import { Pencil } from "lucide-react";
import { Link } from "react-router";
import { BusinessSettingsForm } from "../../../components/forms/BusinessSettingsForm";
import { Button } from "../../../components/ui/Button";
import { SettingsSection } from "../components/SettingsLayout";
import type { SettingsModel } from "../useSettingsModel";

export function BusinessProfileSection({ model }: { model: SettingsModel; }) {
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);
  const { business, t } = model;
  if (!business) return null;
  const groups = [
    { title: t("settings.redesign.basics"), fields: [
      [t("businessForm.name"), business.name], [t("settings.company.type"), t(`businessType.${business.business_type}`)],
      [t("settings.company.timezone"), business.timezone], [t("settings.company.currency"), business.currency],
    ] },
    { title: t("settings.redesign.contacts"), fields: [
      [t("businessForm.phone"), business.phone], [t("settings.company.contactEmail"), business.contact_email],
      [t("settings.company.website"), business.website], [t("businessForm.city"), business.city],
      [t("businessForm.address"), business.address],
    ] },
    { title: t("settings.workflow.companyDetails"), fields: [
      [t("businessForm.legalName"), business.legal_name], [t("settings.workflow.optionalTaxId"), business.tax_id],
      [t("businessForm.invoiceEmail"), business.invoice_email],
    ] },
  ];
  return <SettingsSection id="business-profile" active={model.activeSettingsSection} title={t("settings.section.business-profile")}
    actions={!editing && <Button onClick={() => { setSaved(false); setEditing(true); }}><Pencil size={15} />{t("settings.edit")}</Button>}>
    {editing ? <BusinessSettingsForm initial={business} onDraftStateChange={model.setProfileDraftState}
      onCancel={() => setEditing(false)} onSubmit={async payload => {
        await model.mutation.mutateAsync(payload);
        model.setProfileDraftState({ dirty: false, pending: false });
        setEditing(false);
        setSaved(true);
      }} />
      : <div className="divide-y divide-platforma-border px-4 sm:px-5">
        {saved && <p role="status" className="py-2 text-sm text-platforma-success">{t("common.saved")}</p>}
        {groups.map(group => <section key={group.title} className="space-y-2 py-3">
          <h2 className="text-sm font-bold">{group.title}</h2>
          <dl className="grid max-w-5xl gap-x-10 gap-y-2 text-sm sm:grid-cols-2">
            {group.fields.map(([label, value]) => <div key={label} className="grid min-w-0 grid-cols-[minmax(104px,0.85fr)_minmax(0,1fr)] gap-2">
              <dt className="text-platforma-subtle">{label}</dt><dd className="break-words font-medium">{value || "—"}</dd>
            </div>)}
          </dl>
        </section>)}
        <Link to="/app/loyalty/programs" className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4">
          {t("loyaltyPrograms.title")}
        </Link>
      </div>}
  </SettingsSection>;
}
