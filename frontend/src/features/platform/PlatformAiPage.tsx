import { useSearchParams } from "react-router";

import { Tabs } from "../../components/ui/Tabs";
import { useI18n } from "../../lib/i18n";
import { PlatformAiRules } from "./PlatformAiRules";
import { PlatformAiCalls } from "./PlatformAiCalls";

const sections = ["rules", "calls"] as const;

export function PlatformAiPage() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const section = params.get("section") === "calls" ? "calls" : "rules";

  return <div className="mx-auto max-w-screen-xl space-y-4">
    <Tabs value={section} options={sections.map(value => ({ value, label: t(`platformAi.${value}`) }))}
      appearance="underline" ariaLabel={t("platformAi.title")} idPrefix="platform-ai"
      onChange={value => setParams({ section: value }, { replace: true })} />
    <section role="tabpanel" id="platform-ai-panel-rules" aria-labelledby="platform-ai-tab-rules" hidden={section !== "rules"}>
      <PlatformAiRules />
    </section>
    <section role="tabpanel" id="platform-ai-panel-calls" aria-labelledby="platform-ai-tab-calls" hidden={section !== "calls"}>
      {section === "calls" && <PlatformAiCalls />}
    </section>
  </div>;
}
