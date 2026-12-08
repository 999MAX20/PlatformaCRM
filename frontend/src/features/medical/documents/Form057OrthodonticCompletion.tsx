import { useId, useState } from "react";
import { orthodonticAnomalies, type OrthodonticCompletion } from "../../../api/medicalClinical";
import { useCrmConfirm } from "../../../components/actions/useCrmConfirm";
import { Button } from "../../../components/ui/Button";
import { Modal } from "../../../components/ui/Modal";
import { Textarea } from "../../../components/ui/Textarea";
import { useI18n } from "../../../lib/i18n";

const prefix = "medical.form057OrthoCompletion";

export function Form057OrthodonticCompletion({ value, onChange, disabled }: {
  value?: OrthodonticCompletion;
  onChange?: (value?: OrthodonticCompletion) => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const [editing, setEditing] = useState(false);
  if (!onChange && !value) return null;
  return <section className="space-y-2 border-t border-platforma-border pt-3 text-sm">
    {value && <>
      <h3 className="font-semibold">{t(`${prefix}.recorded`)}</h3>
      <ul className="list-disc pl-5">
        {value.anomalies.map(category => <li key={category}>{t(`${prefix}.anomaly.${category}`)}</li>)}
      </ul>
      <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{value.outcome}</p>
    </>}
    {onChange && <Button type="button" variant="secondary" disabled={disabled} onClick={() => setEditing(true)}>
      {t(value ? `${prefix}.edit` : `${prefix}.add`)}
    </Button>}
    {editing && onChange && <CompletionEditor value={value} onClose={() => setEditing(false)}
      onApply={next => { onChange(next); setEditing(false); }} />}
  </section>;
}

function CompletionEditor({ value, onApply, onClose }: {
  value?: OrthodonticCompletion;
  onApply: (value?: OrthodonticCompletion) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const confirm = useCrmConfirm();
  const formId = useId();
  const [anomalies, setAnomalies] = useState<OrthodonticCompletion["anomalies"]>(value?.anomalies ?? []);
  const [outcome, setOutcome] = useState(value?.outcome ?? "");
  const valid = anomalies.length > 0 && !!outcome.trim();
  const close = async () => {
    const unchanged = JSON.stringify(anomalies) === JSON.stringify(value?.anomalies ?? []) && outcome === (value?.outcome ?? "");
    if (unchanged || await confirm(t("medical.clinical.discard"))) onClose();
  };

  return <Modal open title={t(`${prefix}.add`)} onClose={close} closeOnBackdrop={false} size="md"
    footer={<div className="flex flex-wrap items-center justify-end gap-2">
      <Button type="button" variant="secondary" onClick={close}>{t("common.cancel")}</Button>
      <Button type="submit" form={formId} disabled={!valid}>{t("medical.page.apply")}</Button>
    </div>}>
    <form id={formId} className="space-y-4" onSubmit={event => {
      event.preventDefault();
      if (valid) onApply({ anomalies: orthodonticAnomalies.filter(category => anomalies.includes(category)), outcome: outcome.trim() });
    }}>
      <fieldset className="space-y-2">
        <legend className="mb-2 text-sm font-semibold">{t(`${prefix}.categories`)}</legend>
        {orthodonticAnomalies.map(category => <label key={category} className="flex min-h-9 cursor-pointer items-center gap-3 text-sm">
          <input type="checkbox" className="platforma-focus-ring size-4 shrink-0 accent-brand-600"
            checked={anomalies.includes(category)} onChange={event => setAnomalies(current =>
              event.target.checked ? [...current, category] : current.filter(item => item !== category))} />
          {t(`${prefix}.anomaly.${category}`)}
        </label>)}
      </fieldset>
      <Textarea label={t(`${prefix}.outcome`)} value={outcome} onChange={event => setOutcome(event.target.value)}
        rows={3} maxLength={500} required />
      {value && <Button type="button" variant="ghost" onClick={() => onApply(undefined)}>
        {t(`${prefix}.remove`)}
      </Button>}
    </form>
  </Modal>;
}
