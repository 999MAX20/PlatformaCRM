import type { ReactNode } from "react";
import { Link } from "react-router";
import { ArrowRight, CheckCircle2, Circle, Plus, Sparkles } from "lucide-react";

import { Button } from "../../../components/ui/Button";
import { useI18n } from "../../../lib/i18n";
import type { OnboardingStep } from "../aiAgentsTypes";
export function EmptyAgentsState({ canManage, onCreate }: { canManage: boolean; onCreate: () => void }) {
  const { t } = useI18n();
  return (
    <section className="flex min-w-0 flex-col items-center justify-center py-10 text-center sm:py-16" data-testid="empty-agents-state">
        <h2 className="text-2xl font-black text-midnight">{t("aiAgents.emptyAgentsTitle")}</h2>
        <p className="mt-2 max-w-xl text-sm font-semibold leading-6 text-platforma-faint">
          {t("aiAgents.emptyAgentsText")}
        </p>
        {canManage ? (
          <Button className="mt-5" type="button" data-focus-return-id="ai-agent-create" onClick={onCreate}>
            <Plus aria-hidden="true" size={16} />
            {t("aiAgents.createAgent")}
          </Button>
        ) : null}
    </section>
  );
}

export function HelpCard({ title, text, recommendation }: { title: string; text: string; recommendation: string }) {
  return (
    <div className="rounded-2xl border border-ai-100 bg-ai-50 p-4">
      <div className="flex items-start gap-3">
        <div className="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-white text-ai-700">
          <Sparkles size={18} />
        </div>
        <div>
          <h3 className="font-black text-midnight">{title}</h3>
          <p className="mt-1 text-sm font-semibold leading-6 text-platforma-subtle">{text}</p>
          <p className="mt-2 text-sm font-black leading-6 text-ai-700">{recommendation}</p>
        </div>
      </div>
    </div>
  );
}

export function FieldHint({ children }: { children: ReactNode }) {
  return <p className="mt-2 text-xs font-semibold leading-5 text-platforma-faint">{children}</p>;
}

export function OnboardingProgress({ steps, canViewChannels }: { steps: OnboardingStep[]; canViewChannels: boolean }) {
  const { t } = useI18n();
  return (
    <ul aria-label={t("aiAgents.launchChecklist")} className="space-y-1 border-y border-platforma-border py-3">
      {steps.map(step => <li key={step.href} className="flex min-h-11 items-center gap-3 text-sm font-medium">
        {step.done ? <CheckCircle2 aria-hidden="true" size={18} className="shrink-0 text-platforma-success" />
          : <Circle aria-hidden="true" size={18} className="shrink-0 text-platforma-subtle" />}
        {step.done || (!canViewChannels && step.href.endsWith("/channels")) ? <span>{step.text}</span>
          : <Link to={step.href} className="platforma-focus-ring inline-flex min-h-11 items-center gap-2 text-brand-800 underline">
            {step.text}<ArrowRight size={15} aria-hidden="true" />
          </Link>}
      </li>)}
    </ul>
  );
}
