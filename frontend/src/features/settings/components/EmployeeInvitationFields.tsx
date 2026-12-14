import type { FormEvent } from "react";
import { Input } from "../../../components/ui/Input";
import { Select } from "../../../components/ui/Select";
import { ErrorState } from "../../../components/ui/StateViews";
import { useI18n } from "../../../lib/i18n";
import type { BranchAccessSelection, BusinessInvitation, Id, StaffPosition, TeamMember } from "../../../types";
import type { ColleagueGrant } from "../../../types/identity";
import { BranchAccessFields } from "./TeamBranchAccess";
import { ColleagueGrantFields } from "./ColleagueGrantFields";

export type InvitationFields = {
  name: string;
  email: string;
  phone: string;
  telegram: string;
  position: StaffPosition | "";
  delivery: BusinessInvitation["delivery_channel"];
  branches: BranchAccessSelection;
  colleagueAccess: ColleagueGrant[];
};

export function EmployeeInvitationFields({ value, positions, busy, canGrant, branches, employees, directorId, allowCharts, error, onChange, onSubmit }: {
  directorId: Id;
  allowCharts: boolean;
  value: InvitationFields;
  positions: readonly StaffPosition[];
  busy: boolean;
  canGrant: boolean;
  branches: Parameters<typeof BranchAccessFields>[0]["branches"];
  employees: TeamMember[];
  error: unknown;
  onChange: (fields: InvitationFields) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>, fields: InvitationFields) => void;
}) {
  const { t } = useI18n();
  return <form id="employee-invitation-column-form" onSubmit={event => onSubmit(event, {
    ...value, name: value.name.trim(), email: value.email.trim(),
  })}>
    <fieldset disabled={busy} className="min-w-0 space-y-2">
      <Input label={t("invite.name")} autoComplete="name" data-testid="invitation-column-name"
        value={value.name} maxLength={255} onChange={event => onChange({ ...value, name: event.target.value })} />
      <Input label={t("invite.email")} type="email" autoComplete="email" required
        value={value.email} onChange={event => onChange({ ...value, email: event.target.value })} />
      <Select label={t("settings.table.position")} value={value.position} required portal
        options={[{ value: "", label: t("settings.table.choosePosition") },
          ...positions.map(position => ({ value: position, label: t(`settings.table.position.${position}`) }))]}
        onChange={event => onChange({ ...value, position: event.target.value as StaffPosition })} />
      <Select label={t("settings.direct.delivery")} value={value.delivery} portal
        options={(["email", "manual", "whatsapp", "telegram"] as const).map(delivery => ({
          value: delivery, label: t(`settings.direct.delivery.${delivery}`),
        }))} onChange={event => onChange({ ...value, delivery: event.target.value as InvitationFields["delivery"] })} />
      {value.delivery === "whatsapp" && <Input label={t("invite.phone")} type="tel" required
        value={value.phone} onChange={event => onChange({ ...value, phone: event.target.value })} />}
      {value.delivery === "telegram" && <Input label="Telegram" required
        value={value.telegram} onChange={event => onChange({ ...value, telegram: event.target.value })} />}
      {value.position === "accountant" && <p className="text-xs text-platforma-subtle">{t("settings.table.accountingArea")}</p>}
      {value.position === "assistant" && <p className="text-xs text-platforma-subtle">{t("settings.table.assistantArea")}</p>}
      {canGrant && value.position !== "accountant" && <fieldset className="min-w-0">
        <legend className="mb-1 text-sm font-semibold">{t("branches.access")}</legend>
        <BranchAccessFields value={value.branches} branches={branches} canGrantAll
          onChange={next => onChange({ ...value, branches: next.all_branches ? { ...next, branch_ids: [] } : next })} />
      </fieldset>}
      {canGrant && value.position !== "accountant" && <details className="min-w-0">
        <summary className="platforma-focus-ring min-h-10 cursor-pointer content-center text-sm font-semibold">
          {t("medical.colleagues.grant")}
        </summary>
        <ColleagueGrantFields employees={employees} directorId={directorId} allowCharts={allowCharts} value={value.colleagueAccess}
          onChange={colleagueAccess => onChange({ ...value, colleagueAccess })} />
      </details>}
      {Boolean(error) && <ErrorState error={error} />}
    </fieldset>
  </form>;
}
