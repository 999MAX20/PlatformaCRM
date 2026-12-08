import { useEffect, useState } from "react";
import { ArrowLeft, Copy } from "lucide-react";
import { Link } from "react-router";

import { CrmWorkspacePage } from "../../components/crm";
import { usePageHeader } from "../../components/layout/PageHeaderContext";
import { Button } from "../../components/ui/Button";
import { useI18n } from "../../lib/i18n";

const catalog = [
  { id: "instructions", templates: [
    { title: "aiAgents.templates.catalog.whatsapp", text: ["aiAgents.templates.catalog.whatsappText"] },
    { title: "aiAgents.templates.business.name", text: ["aiAgents.templates.business.role_description", "aiAgents.templates.business.system_prompt"] },
    { title: "aiAgents.templates.clinic.name", text: ["aiAgents.templates.clinic.role_description", "aiAgents.templates.clinic.system_prompt"] },
    { title: "aiAgents.templates.support.name", text: ["aiAgents.templates.support.role_description", "aiAgents.templates.support.system_prompt"] },
    { title: "aiAgents.templates.crm.name", text: ["aiAgents.templates.crm.role_description", "aiAgents.templates.crm.system_prompt"] },
  ] },
  { id: "rules", templates: [
    { title: "aiAgents.rules", text: ["aiAgents.templates.business.rules_text"] },
    { title: "aiSetup.handoffRules", text: ["aiAgents.templates.business.escalation_text"] },
  ] },
  { id: "knowledge", templates: [
    { title: "aiAgents.knowledge.template.prices", text: ["aiAgents.templates.catalog.servicesText"] },
    { title: "aiAgents.knowledge.template.schedule", text: ["aiAgents.templates.catalog.locationText"] },
    { title: "aiAgents.knowledge.template.booking", text: ["aiAgents.templates.catalog.bookingText"] },
  ] },
] as const;

function TemplateArticle({ title, text }: { title: string; text: string }) {
  const { t } = useI18n();
  const [feedback, setFeedback] = useState<"copied" | "failed" | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setFeedback("copied");
    } catch {
      setFeedback("failed");
    }
  };

  return <article className="min-w-0 rounded-xl border border-platforma-border bg-surface-card p-4 sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <h3 className="min-w-0 flex-1 basis-48 break-words text-base font-semibold text-platforma-ink">{title}</h3>
      <Button variant="secondary" type="button" className="min-h-11" aria-label={`${t("common.copy")} · ${title}`} onClick={() => void copy()}>
        <Copy size={16} aria-hidden="true" />{t("common.copy")}
      </Button>
    </div>
    <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-6 text-platforma-text">{text}</p>
    <p className="text-sm font-medium text-platforma-subtle" role="status">
      {feedback && <span className="mt-3 block">{t(`aiAgents.templates.catalog.${feedback}`)}</span>}
    </p>
  </article>;
}

export default function AgentTemplateCatalogPage() {
  const { t } = useI18n();
  const { setPageHeader } = usePageHeader();
  const title = t("aiAgents.templates.catalog.title");
  const headerTitle = t("aiAgents.templates.title");
  useEffect(() => {
    setPageHeader({ title: headerTitle });
    return () => setPageHeader(null);
  }, [setPageHeader, headerTitle]);

  return <CrmWorkspacePage heightClassName="h-auto min-h-0" maxWidthClassName="max-w-4xl"
    className="pb-28 sm:px-6 lg:pb-10" testId="agent-template-catalog">
    <div className="min-w-0 space-y-7">
      <header className="space-y-2">
        <Link to="/app/ai-agents" className="platforma-focus-ring inline-flex min-h-11 items-center gap-2 rounded-control text-sm font-semibold text-brand-800 underline hover:text-brand-900">
          <ArrowLeft size={16} aria-hidden="true" />{t("nav.aiAgents")}
        </Link>
        <h1 className="text-xl font-semibold text-platforma-ink sm:text-2xl">{title}</h1>
        <p className="text-sm leading-6 text-platforma-subtle">{t("aiAgents.templates.catalog.intro")}</p>
      </header>
      <nav aria-label={t("aiAgents.templates.catalog.categories")} className="flex flex-wrap gap-x-5 gap-y-1 border-y border-platforma-border">
        {catalog.map(({ id }) => <a key={id} href={`#${id}`}
          className="platforma-focus-ring inline-flex min-h-11 items-center rounded-control text-sm font-semibold text-brand-800 underline hover:text-brand-900">
          {t(`aiAgents.templates.catalog.${id}`)}
        </a>)}
      </nav>
      {catalog.map(({ id, templates }) => <section key={id} id={id} aria-labelledby={`template-group-${id}`}
        className="min-w-0 scroll-mt-20 space-y-3">
        <h2 id={`template-group-${id}`} className="text-lg font-semibold text-platforma-ink">{t(`aiAgents.templates.catalog.${id}`)}</h2>
        {templates.map(template => <TemplateArticle key={template.title} title={t(template.title)}
          text={template.text.map(key => t(key)).join("\n\n")} />)}
      </section>)}
    </div>
  </CrmWorkspacePage>;
}
