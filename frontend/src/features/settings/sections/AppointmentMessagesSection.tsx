import { CalendarCheck2, CalendarClock, MessageSquare, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { getApiFieldErrors } from "../../../api/client";
import { AppointmentScenarioDraftDialog } from "./AppointmentScenarioDraftDialog";
import { usePageHeader } from "../../../components/layout/PageHeaderContext";
import { Dialog } from "../../../components/ui/Overlay";
import { Button } from "../../../components/ui/Button";
import { MessageTimingInput } from "../components/MessageTimingInput";
import { Select } from "../../../components/ui/Select";
import { ErrorState } from "../../../components/ui/StateViews";
import { Switch } from "../../../components/ui/Switch";
import { Textarea } from "../../../components/ui/Textarea";
import { MessageTemplatePreviewText, MessageTemplateVariables } from "../../../components/forms/MessageTemplateControls";
import type { AppointmentMessageSetting } from "../../../types";
import { SettingsFeedback, SettingsSaveBar } from "../components/SettingsLayout";
import { SettingsQueryState } from "../components/SettingsQueryState";
import { appointmentChannelOptions, appointmentScenarioLabels } from "../settingsConfig";
import type { useSettingsMessages } from "../useSettingsMessages";
import type { useI18n } from "../../../lib/i18n";

const variableNames = ["client_name", "service_name", "date", "time", "business_name", "address_text"] as const;
const scenarioIcons = { confirmation: CalendarCheck2, reminder: CalendarClock, thank_you: MessageSquare };

type Props = ReturnType<typeof useSettingsMessages> & {
  t: ReturnType<typeof useI18n>["t"];
  canEdit: boolean;
};

export function AppointmentMessagesSection({ t, canEdit, createScenarioDraft, appointmentMessageSettings, appointmentMessages, appointmentMessageValue, appointmentMessageDrafts, setAppointmentMessageDrafts, appointmentMessageMutation }: Props) {
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [reviewEnable, setReviewEnable] = useState(false);
  const { setPageHeader } = usePageHeader();
  const { reset: resetCreateScenario } = createScenarioDraft;
  const textarea = useRef<HTMLTextAreaElement>(null);
  const setting = appointmentMessages.find(item => Number(item.id) === selectedId) || appointmentMessages[0];
  const id = Number(setting?.id);
  const meta = setting ? appointmentScenarioLabels[setting.scenario] : undefined;
  const scenarioTitle = (item: AppointmentMessageSetting) => item.is_custom ? item.label : t(appointmentScenarioLabels[item.scenario].titleKey);
  const currentMutation = appointmentMessageMutation.variables?.id === id;
  const error = currentMutation ? appointmentMessageMutation.error : null;
  const fieldErrors = getApiFieldErrors(error);
  const enabled = setting ? Boolean(appointmentMessageValue(setting, "is_enabled")) : false;
  const draft = appointmentMessageDrafts[id];
  const text = setting ? String(appointmentMessageValue(setting, "template_text")) : "";
  const channel = setting ? String(appointmentMessageValue(setting, "channel_policy")) : "";
  const available = setting?.available_channels || ["auto", "system"];
  const choices = appointmentChannelOptions.filter(option => available.includes(option.value) || option.value === channel).map(option => ({
    value: option.value, label: available.includes(option.value) ? t(option.labelKey) : t("settings.appointmentMessages.unavailableChannel", { channel: t(option.labelKey) }),
  }));
  if (channel && !choices.some(option => option.value === channel)) choices.push({ value: channel, label: t("settings.appointmentMessages.unavailableChannel", { channel: channel === "sms" ? "SMS" : channel }) });

  useEffect(() => {
    setPageHeader({ title: t("outreach.title"), primaryAction: canEdit ? {
      label: t("settings.outreachSetup.addScenario"), icon: Plus, showOnMobile: true,
      disabled: !appointmentMessageSettings.isSuccess || appointmentMessageMutation.isPending,
      onClick: () => { resetCreateScenario(); setCreating(true); },
    } : undefined });
    return () => setPageHeader(null);
  }, [appointmentMessageMutation.isPending, appointmentMessageSettings.isSuccess, canEdit, resetCreateScenario, setPageHeader, t]);

  function update(values: Partial<AppointmentMessageSetting>) {
    if (!canEdit) return;
    setAppointmentMessageDrafts(current => {
      const next = { ...current, [id]: { ...current[id], ...values } };
      for (const key of Object.keys(next[id]) as Array<keyof AppointmentMessageSetting>) {
        if (next[id][key] === setting[key]) delete next[id][key];
      }
      if (!Object.keys(next[id]).length) delete next[id];
      return next;
    });
    if (currentMutation && !appointmentMessageMutation.isPending) appointmentMessageMutation.reset();
  }
  const sampleAddress = t("settings.redesign.previewAddress");
  const sampleValues = new Map([
    ["client_name", t("settings.redesign.previewClient")],
    ["service_name", t("settings.redesign.previewService")],
    ["business_name", t("settings.redesign.previewBusiness")],
    ["date", "27.11"],
    ["time", "15:30"],
    ["end_time", "16:00"],
    ["resource_name", t("settings.redesign.previewResource")],
    ["resource_text", t("settings.redesign.previewResourceText")],
    ["address", sampleAddress],
    ["address_text", t("settings.redesign.previewAddressText", { address: sampleAddress })],
  ]);
  const preview = text.replace(/\{\{|\}\}|\{([a-z_]+)\}/g, (token, name: string | undefined) =>
    name ? sampleValues.get(name) ?? token : token[0],
  );
  function checkReadiness(item: AppointmentMessageSetting) {
    const template = appointmentMessageValue(item, "template_text");
    const policy = appointmentMessageValue(item, "channel_policy");
    const channels = item.available_channels ?? ["auto", "system"];
    const offset = appointmentMessageValue(item, "offset_minutes");
    const hasInvalidFields = /[{}]/.test(template.replace(/\{\{|\}\}|\{([a-z_]+)\}/g,
      (token, field: string | undefined) => !field || sampleValues.has(field) ? "" : token));
    const issue = !template.trim() ? "settings.outreachSetup.emptyText"
      : hasInvalidFields ? "settings.outreachSetup.invalidFields"
      : !Number.isInteger(offset) || Math.abs(offset) > 43200 || (item.scenario === "thank_you" ? offset < 0 : offset >= 0)
        ? "settings.outreachSetup.invalidTime"
        : !channels.includes(policy) ? "settings.outreachSetup.missingChannel" : null;
    const staffOnly = policy === "system" || (policy === "auto" && !channels.some(value => value !== "auto" && value !== "system"));
    return { issue, staffOnly };
  }
  const activationBlocked = Boolean(setting && !setting.is_enabled && enabled &&
    (!appointmentMessageSettings.isSuccess || checkReadiness(setting).issue));
  const hasFieldError = ["offset_minutes", "channel_policy", "template_text", "is_enabled"].some(key => fieldErrors[key]?.length);
  return <section id="appointment-messages" className="min-w-0">
    {canEdit && creating && <AppointmentScenarioDraftDialog create={createScenarioDraft} onClose={() => setCreating(false)}
      onCreated={savedId => { setSelectedId(savedId); setCreating(false); }} />}
    <Dialog open={canEdit && reviewEnable} onClose={() => setReviewEnable(false)} title={t("settings.outreachSetup.title")} size="lg" backdropBlur={false}
      footer={reviewEnable && setting ? <Button type="button"
        disabled={!appointmentMessageSettings.isSuccess || Boolean(checkReadiness(setting).issue)}
        onClick={() => { update({ is_enabled: true }); setReviewEnable(false); }}>
        {t("settings.outreachSetup.enable")}
      </Button> : undefined}>
      <div className="space-y-5">
        <div>
          <h3 className="mb-2 font-semibold">{t("settings.outreachSetup.sources")}</h3>
          <dl className="divide-y divide-platforma-border text-sm">
            {["address", "service", "specialist", "time"].map(source => <div key={source} className="grid gap-1 py-2 sm:grid-cols-[8rem_1fr]">
              <dt className="font-medium">{t(`settings.outreachSetup.${source}`)}</dt>
              <dd className="text-platforma-subtle">{t(`settings.outreachSetup.${source}Source`)}</dd>
            </div>)}
          </dl>
        </div>
        <div>
          <h3 className="mb-2 font-semibold">{t("settings.outreachSetup.readiness")}</h3>
          {appointmentMessageSettings.isSuccess ? <ul className="divide-y divide-platforma-border text-sm">
            {appointmentMessages.map(item => {
              const { issue, staffOnly } = checkReadiness(item);
              return <li key={item.id} className="grid gap-1 py-2 sm:grid-cols-2">
                <span className="font-medium">{scenarioTitle(item)}</span>
                <span className={issue ? "text-platforma-danger" : "text-platforma-subtle"}>
                  {t(issue ?? (staffOnly ? "settings.outreachSetup.staffOnly" : "settings.outreachSetup.ready"))}
                </span>
              </li>;
            })}
          </ul> : <SettingsQueryState queries={[appointmentMessageSettings]} />}
          <p className="mt-2 text-xs text-platforma-subtle">{t("settings.outreachSetup.deliveryNote")}</p>
        </div>
      </div>
    </Dialog>
    {!appointmentMessageSettings.isSuccess && <SettingsQueryState queries={[appointmentMessageSettings]} />}
    {appointmentMessageSettings.isSuccess && !appointmentMessages.length && <p className="text-sm text-platforma-subtle">{t("settings.redesign.noScenarios")}</p>}
    {setting && meta && !appointmentMessageSettings.isError && <div>
      <div className="grid min-w-0 gap-5 lg:grid-cols-[minmax(10rem,15%)_minmax(0,1fr)] lg:gap-6">
        <nav aria-label={t("outreach.workspace.templates")} className="flex flex-wrap content-start gap-2 lg:flex-col lg:border-r lg:border-platforma-border lg:pr-4">
          {appointmentMessages.map(item => {
            const Icon = scenarioIcons[item.scenario];
            const active = Number(item.id) === id;
            return <button key={item.id} type="button" aria-pressed={active} disabled={appointmentMessageMutation.isPending}
              onClick={() => setSelectedId(Number(item.id))}
              className={"platforma-focus-ring flex min-h-12 min-w-0 max-w-full items-center gap-3 rounded-control p-3 text-left text-sm lg:w-full " + (active ? "bg-brand-50 text-brand-700" : "text-platforma-subtle hover:bg-surface-hover")}>
              <Icon aria-hidden="true" size={18} className="shrink-0" />
              <span className="min-w-0 break-words"><span className="block font-semibold">{scenarioTitle(item)}</span><span className="mt-1 block text-xs">{t(item.is_custom ? "settings.outreachSetup.draft" : item.is_enabled ? "settings.enabled" : "settings.paused")}{appointmentMessageDrafts[Number(item.id)] ? " · " + t("settings.redesign.unsaved") : ""}</span></span>
            </button>;
          })}
        </nav>
        <div className="grid min-w-0 gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(14rem,28%)]">
          <div className="min-w-0">
            <div className="mb-4 flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <h2 className="min-w-0 break-words text-base font-bold">{scenarioTitle(setting)}</h2>
              {setting.is_custom ? <span className="text-sm text-platforma-subtle">{t("settings.outreachSetup.draft")}</span> : <div className="flex min-h-11 shrink-0 items-center gap-3"><span className="text-sm text-platforma-subtle">{t(enabled ? "settings.enabled" : "settings.paused")}</span>{canEdit && <Switch checked={enabled} label={t(meta.titleKey)} isLoading={appointmentMessageMutation.isPending}
                onChange={is_enabled => {
                  if (is_enabled && !setting.is_enabled) setReviewEnable(true);
                  else update({ is_enabled });
                }} />}</div>}
            </div>
            {activationBlocked && <p role="alert" className="mb-3 text-sm text-platforma-danger">
              {t(checkReadiness(setting).issue ?? "settings.outreachSetup.notChecked")}
            </p>}
            {fieldErrors.is_enabled && <p role="alert" className="mb-3 text-sm text-platforma-danger">{fieldErrors.is_enabled.join(" ")}</p>}
            <form id="settings-message-form" className="min-w-0" onSubmit={event => {
              event.preventDefault(); if (canEdit && draft && !activationBlocked) appointmentMessageMutation.mutate({ id, payload: draft }, { onError: () => window.requestAnimationFrame(() => document.querySelector<HTMLElement>('#settings-message-form [aria-invalid="true"]')?.focus()) });
            }}>
              <fieldset disabled={!canEdit || appointmentMessageMutation.isPending} className="min-w-0 space-y-4">
                <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                  <MessageTimingInput key={id} minutes={Number(appointmentMessageValue(setting, "offset_minutes"))} after={setting.scenario === "thank_you"}
                    error={fieldErrors.offset_minutes?.join(" ")} onChange={offset_minutes => update({ offset_minutes })} />
                  <Select label={t("settings.appointmentMessages.deliveryChannel")} value={channel} options={choices} error={fieldErrors.channel_policy?.join(" ")}
                    onChange={event => update({ channel_policy: event.target.value as AppointmentMessageSetting["channel_policy"] })} />
                </div>
                <p className="text-xs leading-5 text-platforma-subtle">{t("settings.appointmentMessages.channelStatus")}</p>
                {channel === "auto" && <p className="text-xs leading-5 text-platforma-subtle">{t("settings.clarity.channelAuto")}</p>}
                <Textarea ref={textarea} label={t("settings.appointmentMessages.templateText")} rows={7} value={text} error={fieldErrors.template_text?.join(" ")} onChange={event => update({ template_text: event.target.value })} />
                {canEdit && <MessageTemplateVariables names={variableNames} textarea={textarea} text={text}
                  onChange={(template_text) => update({ template_text })} />}
              </fieldset>
            </form>
          </div>
          <aside className="min-w-0 space-y-3 border-t border-platforma-border pt-4 xl:border-l xl:border-t-0 xl:pl-6 xl:pt-2">
            <h3 className="text-sm font-bold">{t("settings.redesign.preview")}</h3>
            <p className="text-xs leading-5 text-platforma-subtle">{t("settings.redesign.templatePreviewNote")}</p>
            <p className="text-xs leading-5 text-platforma-subtle">
              {sampleValues.get("client_name")} · {sampleValues.get("service_name")} · {sampleValues.get("date")}, {sampleValues.get("time")}
            </p>
            <MessageTemplatePreviewText testId="appointment-message-preview">{preview || "—"}</MessageTemplatePreviewText>
          </aside>
        </div>
      </div>
      {canEdit && <SettingsSaveBar feedback={error && !hasFieldError ? <ErrorState error={error} inFlow /> : draft ? <p className="text-sm text-platforma-subtle">{t("settings.redesign.unsaved")}</p> : <SettingsFeedback saved={currentMutation && appointmentMessageMutation.isSuccess} />}>
        <Button variant="secondary" type="button" disabled={!draft || appointmentMessageMutation.isPending} onClick={() => { setAppointmentMessageDrafts(current => { const next = { ...current }; delete next[id]; return next; }); if (currentMutation) appointmentMessageMutation.reset(); }}>{t("common.cancel")}</Button>
        <Button type="submit" form="settings-message-form" disabled={!draft || activationBlocked} isLoading={appointmentMessageMutation.isPending}>{t("settings.appointmentMessages.saveScenario")}</Button>
      </SettingsSaveBar>}
    </div>}
  </section>;
}
