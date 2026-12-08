import { useRef, useState } from "react";
import { ArrowLeft, Check } from "lucide-react";
import { createRoot } from "react-dom/client";

import { Button } from "../../src/components/ui/Button";

import { Tabs } from "../../src/components/ui/Tabs";
import { I18nProvider } from "../../src/lib/i18n";
import "../../src/styles.css";
import { PageErrorIllustration } from "../../src/components/ui/PageErrorIllustration";

const scenarios = [
  { value: "404", label: "404", title: "Страница не найдена", message: "Проверьте адрес или вернитесь в CRM." },
  { value: "403", label: "403", title: "У вас нет доступа к этому разделу", message: "Для вашей роли раздел недоступен." },
  { value: "503", label: "Сбой загрузки", title: "Раздел не открылся", message: "Сервер временно недоступен. Попробуйте загрузить раздел ещё раз." },
] as const;
type Scenario = typeof scenarios[number]["value"];
function Preview() {
  const [scenario, setScenario] = useState<Scenario>("404");
  const [revision, setRevision] = useState(0);
  return <div className="min-h-screen bg-surface-muted text-platforma-text">
    <header className="border-b border-platforma-border bg-surface-card">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3">
        <span className="text-base font-bold text-platforma-ink">PlatformaCRM</span>
        <Tabs options={[...scenarios]} value={scenario} onChange={value => {
          setScenario(value);
          setRevision(previous => previous + 1);
        }} ariaLabel="Сценарий ошибки" />
      </div>
    </header>
    <ScenarioContent key={revision} scenario={scenario} reset={() => setRevision(previous => previous + 1)} />
  </div>;
}

function ScenarioContent({ scenario, reset }: { scenario: Scenario; reset: () => void }) {
  const [resolved, setResolved] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [attempts, setAttempts] = useState(0);
  const inFlight = useRef(false);
  const { title, message } = scenarios.find(item => item.value === scenario)!;
  const canRetry = scenario === "503";

  async function retry() {
    if (inFlight.current) return;
    inFlight.current = true;
    setRetrying(true);
    await new Promise(resolve => window.setTimeout(resolve, 1600));
    inFlight.current = false;
    setRetrying(false);
    setAttempts(attempts + 1);
    if (attempts > 0) setResolved(true);
  }

  return <main className="error-preview mx-auto max-w-5xl min-h-[calc(100svh-72px)] px-4">
    <section className="error-preview-copy">
      <span className="error-preview-code" aria-hidden="true">{resolved ? <Check size={19} /> : scenario}</span>
      <h1>{resolved ? "Записи" : title}</h1>
      <p role="status">{resolved
        ? canRetry && attempts > 1 ? "Раздел снова доступен." : "Вы вернулись в CRM."
        : retrying ? "Подключаемся к серверу…"
        : attempts > 0 ? "Сервер всё ещё недоступен. Можно повторить загрузку."
        : message}</p>
      <div className="error-preview-actions">
        {resolved ? <Button size="lg" onClick={reset}>Повторить сценарий</Button> : <>
          {canRetry ? <Button size="lg" isLoading={retrying} onClick={() => void retry()}>Повторить</Button> : null}
          <Button size="lg" variant={canRetry ? "secondary" : "primary"} onClick={() => setResolved(true)}>
            <ArrowLeft aria-hidden="true" size={16} /> Перейти в CRM
          </Button>
        </>}
      </div>
    </section>
    <PageErrorIllustration scenario={scenario} resolved={resolved} />
  </main>;
}

createRoot(document.getElementById("root")!).render(<I18nProvider><Preview /></I18nProvider>);
