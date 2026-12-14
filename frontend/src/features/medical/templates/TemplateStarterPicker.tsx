import { useEffect, useState } from "react";
import { medicalTemplatesApi, type TemplateLibraryData, type TemplateSeed } from "../../../api/medicalTemplates";
import { Button } from "../../../components/ui/Button";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { useI18n } from "../../../lib/i18n";
import { medicalRoleDenied } from "../roles/useMedicalRolePage";
import { consentSeed, consentStarters, otherStarters, templateStarter, templateStarterTitle } from "./templateStarters";

export function TemplateStarterPicker({ businessId, onChoose, disabled, onDenied }: {
  businessId: number; onChoose: (starter: TemplateSeed) => Promise<boolean>;
  disabled: boolean; onDenied: (cause: unknown) => void;
}) {
  const { t, language } = useI18n();
  const [open, setOpen] = useState(false);
  const [catalog, setCatalog] = useState<TemplateLibraryData | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setError(null); setCatalog(null);
    void medicalTemplatesApi.library(businessId, language, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      if (result.language !== language) throw new Error("Library language mismatch");
      setCatalog(result);
    }).catch(cause => {
      if (controller.signal.aborted) return;
      if (medicalRoleDenied(cause)) onDenied(cause);
      else setError(cause);
    });
    return () => controller.abort();
  }, [businessId, language, open, attempt, onDenied]);
  async function choose(starter: TemplateSeed) {
    if (await onChoose(starter)) setOpen(false);
  }
  function option(key: string, starter: TemplateSeed | null, title: string) {
    return <li key={key} className="min-w-0">
      <Button type="button" variant="ghost" className="h-auto min-h-11 w-full justify-start whitespace-normal text-left"
        disabled={disabled || !starter} onClick={() => starter && void choose(starter)}>{title}</Button>
    </li>;
  }
  return <details open={open} onToggle={event => setOpen(event.currentTarget.open)}
    className="rounded-control border border-platforma-border bg-surface-card">
    <summary className="platforma-focus-ring cursor-pointer px-3 py-3 font-medium">{t("medical.templateStarters.title")}</summary>
    <div className="space-y-3 border-t border-platforma-border p-3" data-testid="medical-template-starters">
      <p className="text-sm text-platforma-subtle">{t("medical.templateStarters.help")}</p>
      <section className="space-y-1">
        <h3 className="text-sm font-semibold">{t("medical.templateStarters.consent")}</h3>
        {error ? <ErrorState error={error} inFlow action={<Button type="button"
          onClick={() => setAttempt(value => value + 1)}>{t("common.retry")}</Button>} />
          : catalog?.language !== language ? open && <LoadingState /> : <ul className="grid gap-1 sm:grid-cols-2">
            {consentStarters.map(name => {
              const row = catalog.results.find(entry => entry.code === name + "_consent");
              return option(name, row ? consentSeed(row, language, t) : null, templateStarterTitle(name, t));
            })}
          </ul>}
      </section>
      <section className="space-y-1">
        <h3 className="text-sm font-semibold">{t("medical.templateStarters.other")}</h3>
        <ul className="grid gap-1 sm:grid-cols-2">
          {otherStarters.map(name => option(name, templateStarter(name, language, t), templateStarterTitle(name, t)))}
        </ul>
      </section>
    </div>
  </details>;
}
