import type { ReactNode } from "react";
import { Check, Circle } from "lucide-react";
import { useI18n } from "../../lib/i18n";

type Phase = "preparation" | "examination" | "completed";

export function AppointmentPreparationCard({ phase, title, children, testId }: {
  phase: Phase; title: string; children: ReactNode; testId?: string;
}) {
  const { t } = useI18n();
  const phases = ["preparation", "examination", "completed"] as const;
  const labels = ["medical.preparation.title", "medical.page.exam", "medical.completion.title"];
  const current = phases.indexOf(phase);
  return <section className="appointment-summary-card space-y-3" data-testid={testId}>
    <ol className="appointment-flow-steps" aria-label={t("medical.page.encounter")}>
      {phases.map((step, index) => <li key={step} aria-current={index === current ? "step" : undefined}>
        {index < current || phase === "completed" ? <Check size={16} aria-hidden /> : <Circle size={16} aria-hidden />}
        <span>{t(phase === "completed" && index === current ? "status.visit_completed" : labels[index])}</span>
      </li>)}
    </ol>
    <h2>{title}</h2>
    {children}
  </section>;
}
