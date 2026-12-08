import { useState, type FormEvent } from "react";
import { Button } from "../../../components/ui/Button";
import { Input } from "../../../components/ui/Input";
import { Dialog } from "../../../components/ui/Overlay";
import { Select } from "../../../components/ui/Select";
import { Textarea } from "../../../components/ui/Textarea";
import { useI18n } from "../../../lib/i18n";
import { MessageTimingInput } from "../components/MessageTimingInput";
import { SettingsFeedback } from "../components/SettingsLayout";
import { appointmentChannelOptions, appointmentScenarioLabels } from "../settingsConfig";
import type { useSettingsMessages } from "../useSettingsMessages";
import type { AppointmentMessageSetting } from "../../../types";

type Props = {
  create: ReturnType<typeof useSettingsMessages>["createScenarioDraft"];
  onClose: () => void;
  onCreated: (id: number) => void;
};

export function AppointmentScenarioDraftDialog({ create, onClose, onCreated }: Props) {
  const { t } = useI18n();
  const [label, setLabel] = useState("");
  const [scenario, setScenario] = useState<AppointmentMessageSetting["scenario"]>("reminder");
  const [offset, setOffset] = useState(-60);
  const [channel, setChannel] = useState<AppointmentMessageSetting["channel_policy"]>("auto");
  const [template, setTemplate] = useState("");

  function close() {
    if (create.isPending) return;
    create.reset();
    onClose();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (create.isPending || !label.trim() || !template.trim()) return;
    create.mutate({ label: label.trim(), scenario, offset_minutes: offset, channel_policy: channel, template_text: template }, {
      onSuccess: saved => onCreated(Number(saved.id)),
    });
  }

  return <Dialog open title={t("settings.outreachSetup.addScenario")} onClose={close} size="lg" backdropBlur={false} closeOnBackdrop={false}
    footer={<>
      <Button type="button" variant="secondary" disabled={create.isPending} onClick={close}>{t("common.cancel")}</Button>
      <Button type="submit" form="appointment-scenario-draft" isLoading={create.isPending} disabled={!label.trim() || !template.trim()}>
        {t("settings.outreachSetup.saveDraft")}
      </Button>
    </>}>
    <form id="appointment-scenario-draft" className="space-y-4" onSubmit={submit}>
      <fieldset className="min-w-0 space-y-4" disabled={create.isPending}>
        <Input label={t("settings.outreachSetup.scenarioName")} value={label} maxLength={120} required onChange={event => setLabel(event.target.value)} />
        <Select label={t("settings.outreachSetup.event")} value={scenario}
          options={Object.entries(appointmentScenarioLabels).map(([value, meta]) => ({ value, label: t(meta.titleKey) }))}
          onChange={event => {
            const next = event.target.value as AppointmentMessageSetting["scenario"];
            setScenario(next);
            setOffset(next === "thank_you" ? 30 : -60);
          }} />
        <MessageTimingInput key={scenario} minutes={offset} after={scenario === "thank_you"} onChange={setOffset} />
        <Select label={t("settings.appointmentMessages.deliveryChannel")} value={channel}
          options={appointmentChannelOptions.map(option => ({ value: option.value, label: t(option.labelKey) }))}
          onChange={event => setChannel(event.target.value as AppointmentMessageSetting["channel_policy"])} />
        <Textarea label={t("settings.appointmentMessages.templateText")} value={template} onChange={event => setTemplate(event.target.value)} required rows={5} />
      </fieldset>
      {create.error ? <SettingsFeedback error={create.error} /> : null}
    </form>
  </Dialog>;
}
