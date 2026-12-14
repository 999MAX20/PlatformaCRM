import type { ReactNode } from "react";
import { Input } from "../../../components/ui/Input";
import { Textarea } from "../../../components/ui/Textarea";
import { Select } from "../../../components/ui/Select";
import { Button } from "../../../components/ui/Button";
import { ToggleSwitch } from "../../../components/ui/Switch";
import { useI18n } from "../../../lib/i18n";
import type { AgentFormState, BotDraftState } from "../aiAgentsTypes";
import { customerActionsFromSettings, customerActionsSettings, type CreationPolicy } from "../customerActions";
import { CustomerSafetySettings } from "./CustomerSafetySettings";

export function AgentActionsSection({ botDraft, setBotDraft, form, setForm, canManage, legacyChannelActions }: {
  botDraft: BotDraftState;
  setBotDraft: React.Dispatch<React.SetStateAction<BotDraftState>>;
  form: AgentFormState;
  setForm: React.Dispatch<React.SetStateAction<AgentFormState>>;
  canManage: boolean;
  legacyChannelActions: boolean;
}) {
  const { t } = useI18n();
  const config = customerActionsFromSettings(botDraft.settings_json);
  const bookingFields = ["full_name", "phone", "date_of_birth", "sex"] as const;
  const savedFields = botDraft.settings_json.booking_contact_fields;
  const contactFields = Array.isArray(savedFields) ? bookingFields.filter(field => savedFields.includes(field)) : [];
  const bookingEnabled = config.enabled && config.auto_send_reply && config.create_appointment
    && config.appointment_creation_policy === "automatic" && form.allowed_tools.includes("create_appointment");
  const setContactFields = (fields: readonly string[]) => setBotDraft(current => ({
    ...current, settings_json: { ...current.settings_json, booking_contact_fields: fields },
  }));
  const raw = botDraft.settings_json.auto_crm_pipeline as Record<string, unknown> | undefined;
  const legacy = raw?.mode !== "customer_actions" && (Boolean(raw && Object.keys(raw).length) || legacyChannelActions);
  const canEditPolicies = canManage && !legacy;
  const canEditIntake = canEditPolicies && bookingEnabled && form.allowed_tools.includes("create_client");
  const canEditChanges = canEditPolicies && config.enabled && config.auto_send_reply;
  const update = (patch: Partial<typeof config>, tool?: string, enabled?: boolean) => {
    setBotDraft(current => ({ ...current, settings_json: customerActionsSettings(current.settings_json, patch) }));
    setForm(current => {
      const tools = current.allowed_tools.filter(item => item !== "create_lead" && item !== "create_deal" && item !== tool);
      if (tool && enabled) tools.push(tool);
      return { ...current, allowed_tools: tools };
    });
  };
  const options = [
    { value: "off", label: t("aiAgents.authority.off") },
    { value: "staff_confirmation", label: t("aiAgents.authority.staffConfirmation") },
    { value: "automatic", label: t("aiAgents.authority.automatic") },
  ];
  const creationSelect = (action: "task" | "appointment") => {
    const tool = `create_${action}`;
    const field = `${action}_creation_policy` as const;
    const enabled = form.allowed_tools.includes(tool) && (action !== "appointment" || config.create_appointment);
    const actionOptions = action === "task" ? options : options.map(option => option.value === "automatic"
      ? { ...option, label: t("aiAgents.actions.bookingAutomatic") } : option);
    return <div className="max-w-2xl">
      <Select density="compact" className="min-h-11 [&>span]:whitespace-normal [&>span]:text-clip"
        label={t(`aiAgents.actions.${action}`)} value={enabled ? config[field] : "off"}
        disabled={!canEditPolicies || !config.enabled} options={actionOptions}
        onChange={event => {
          const value = event.target.value;
          update({ [field]: value === "off" ? "staff_confirmation" : value as CreationPolicy,
            ...(action === "appointment" ? { create_appointment: value !== "off" } : {}),
          }, tool, value !== "off");
        }} />
      <p className="mt-1 text-sm text-platforma-subtle">{t(`aiAgents.actions.${action}Hint`)}</p>
    </div>;
  };
  const replyMode = !config.enabled ? "off" : config.auto_send_reply ? "automatic" : "staff";
  return <div className="max-w-[880px]">
    {legacy && <div className="mb-4 space-y-2 rounded-lg border border-platforma-border p-3">
      <p className="text-sm text-platforma-subtle">{t("aiAgents.actions.legacyHint")}</p>
      <Button variant="secondary" disabled={!canManage} onClick={() => update({})}>{t("aiAgents.actions.update")}</Button>
    </div>}
    <ActionGroup title={t("aiAgents.actions.group.replies")} summary={t(`aiAgents.actions.replyMode.${replyMode}`)}>
      <ActionToggle title={t("aiAgents.actions.processing")} hint={t("aiAgents.actions.processingHint")}
        checked={config.enabled} disabled={!canEditPolicies} onChange={enabled => update({ enabled })} />
      <ActionToggle title={t("aiAgents.control.autoReplyTitle")} hint={t("aiAgents.control.autoReplyText")}
        checked={config.auto_send_reply} disabled={!canEditPolicies || !config.enabled}
        onChange={auto_send_reply => update({ auto_send_reply })} />
    </ActionGroup>
    <ActionGroup title={t("aiAgents.actions.group.booking")} initiallyOpen>
      <ActionToggle title={t("aiAgents.actions.viewAvailability")}
        hint={t(config.create_appointment ? "aiAgents.actions.viewIncluded"
          : botDraft.settings_json.use_management_data === false ? "aiAgents.actions.viewManagement" : "aiAgents.actions.viewHint")}
        checked={config.create_appointment || botDraft.settings_json.view_availability === true}
        disabled={!canEditPolicies || !config.enabled || config.create_appointment ||
          (botDraft.settings_json.use_management_data === false && !botDraft.settings_json.view_availability)}
        onChange={checked => setBotDraft(current => ({
          ...current, settings_json: { ...customerActionsSettings(current.settings_json, {}), view_availability: checked },
        }))} />
      {creationSelect("appointment")}
      <ActionToggle title={t("aiAgents.functions.clientTitle")} hint={t("aiAgents.actions.clientHint")}
        checked={form.allowed_tools.includes("create_client")} disabled={!canEditPolicies || !config.enabled}
        onChange={enabled => update({}, "create_client", enabled)} />
      <div className="space-y-1 border-y border-platforma-border py-2">
        <ActionToggle title={t("aiAgents.actions.bookingContact")}
          hint={t(canEditIntake || !canManage ? "aiAgents.actions.bookingContactHint" : "aiAgents.actions.bookingContactUnavailable")}
          checked={contactFields.length > 0} disabled={!canEditIntake}
          onChange={enabled => setContactFields(enabled ? ["full_name"] : [])} />
        {contactFields.length > 0 && <>
          <p className="text-sm text-platforma-subtle">{t("aiAgents.actions.bookingContactDefault")}</p>
          <details>
            <summary className="platforma-focus-ring min-h-11 cursor-pointer py-3 text-sm font-semibold">{t("aiAgents.actions.bookingContactExtra")}</summary>
            <fieldset className="grid min-w-0 gap-2 pb-3 sm:grid-cols-2" disabled={!canEditIntake}>
              <legend className="sr-only">{t("aiAgents.actions.bookingContactFields")}</legend>
              {bookingFields.slice(1).map(field => <label key={field} className="flex min-h-10 items-center gap-3 text-sm">
                <input type="checkbox" className="platforma-focus-ring size-4 shrink-0 accent-brand-600" checked={contactFields.includes(field)}
                  onChange={event => setContactFields(bookingFields.filter(item =>
                    item === field ? event.target.checked : contactFields.includes(item)))} />
                {t(`aiAgents.actions.bookingContactField.${field}`)}
              </label>)}
            </fieldset>
          </details>
        </>}
      </div>
      {([
        ["auto_reschedule", "aiAgents.actions.appointmentChanges.reschedule", "aiAgents.actions.appointmentChanges.rescheduleHint"],
        ["auto_cancel", "aiAgents.actions.appointmentChanges.cancel", "aiAgents.actions.appointmentChanges.cancelHint"],
      ] as const).map(([key, title, hint]) =>
        <ActionToggle key={key} title={t(title)} hint={t(hint)}
          checked={botDraft.settings_json[key] === true}
          disabled={!canEditPolicies || (!canEditChanges && botDraft.settings_json[key] !== true)}
          onChange={checked => setBotDraft(current => ({
            ...current, settings_json: { ...customerActionsSettings(current.settings_json, {}), [key]: checked },
          }))} />)}
    </ActionGroup>
    <ActionGroup title={t("aiAgents.actions.group.handoff")}>
      <Textarea className="min-h-20 py-2" rows={2} label={t("aiSetup.handoffRules")} value={form.escalation_text}
        disabled={!canManage} onChange={event => setForm(current => ({ ...current, escalation_text: event.target.value }))} />
      <CustomerSafetySettings botDraft={botDraft} setBotDraft={setBotDraft} canManage={canManage}>
        <Input className="sm:min-h-9" type="number" min={120} max={2000} step={1}
          label={t("aiAgents.control.maxReplyChars")} value={config.max_auto_reply_chars} disabled={!canEditPolicies}
          onChange={event => update({ max_auto_reply_chars: Number(event.target.value) })} />
      </CustomerSafetySettings>
    </ActionGroup>
    <ActionGroup title={t("aiAgents.actions.group.tasks")}>{creationSelect("task")}</ActionGroup>
  </div>;
}

function ActionGroup({ title, summary, initiallyOpen = false, children }: {
  title: string; summary?: string; initiallyOpen?: boolean; children: ReactNode;
}) {
  return <details open={initiallyOpen || undefined} className="border-b border-platforma-border">
    <summary className="platforma-focus-ring min-h-11 cursor-pointer py-3 text-sm font-semibold sm:text-base">
      <span className="ml-2 inline-flex max-w-[calc(100%-2rem)] flex-wrap items-baseline gap-x-3 gap-y-1 align-top">
        <span>{title}</span>
        {summary && <span className="text-sm font-normal text-platforma-subtle">{summary}</span>}
      </span>
    </summary>
    <div className="space-y-3 pb-5 sm:pl-6">{children}</div>
  </details>;
}

function ActionToggle({ title, hint, checked, disabled, onChange }: {
  title: string; hint: string; checked: boolean; disabled: boolean; onChange: (value: boolean) => void;
}) {
  return <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-4">
    <div className="py-2 text-sm"><h3 className="font-semibold text-midnight">{title}</h3>
      <p className="mt-1 text-platforma-subtle">{hint}</p></div>
    <div className="flex min-h-11 items-center"><ToggleSwitch label={title} checked={checked} disabled={disabled} onChange={onChange} /></div>
  </div>;
}
