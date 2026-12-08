import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, Link, RouterProvider, useBlocker } from "react-router";
import { I18nProvider, useI18n } from "../../src/lib/i18n";
import { ActionConfirmProvider } from "../../src/components/actions/ActionConfirmProvider";
import { useCrmConfirm } from "../../src/components/actions/useCrmConfirm";
import { ClinicalSectionInput } from "../../src/features/medical/ClinicalSectionInput";
import type { ClinicalContent } from "../../src/api/medicalClinical";
import "@fontsource-variable/manrope";
import "../../src/styles.css";

function Editor() {
  const [content, setContent] = useState<ClinicalContent>({ plan: "Draft plan", plan_steps: [{ id: "step", description: "Retained step" }] });
  const confirm = useCrmConfirm();
  const { t } = useI18n();
  const blocker = useBlocker(true);
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    let active = true;
    void confirm(t("medical.clinical.discard")).then(allowed => {
      if (active) { if (allowed) blocker.proceed(); else blocker.reset(); }
    });
    return () => { active = false; };
  }, [blocker, confirm, t]);
  return <main className="mx-auto max-w-2xl p-6">
    <LifetimeProbe />
    <Link to="/confirm-finished">Leave editor</Link>
    <ClinicalSectionInput field="plan" content={content} onChange={setContent} />
    <output data-testid="draft-json">{JSON.stringify(content)}</output>
  </main>;
}

function LifetimeProbe() {
  const [mounted, setMounted] = useState(true);
  const [actions, setActions] = useState(0);
  useEffect(() => {
    const unmount = () => setMounted(false);
    window.addEventListener("test:unmount-confirm-owner", unmount);
    return () => window.removeEventListener("test:unmount-confirm-owner", unmount);
  }, []);
  return <><output data-testid="confirmed-actions">{actions}</output>{mounted && <ConfirmOwner onAction={() => setActions(value => value + 1)} />}</>;
}

function ConfirmOwner({ onAction }: { onAction: () => void }) {
  const confirm = useCrmConfirm();
  const { t } = useI18n();
  return <button data-testid="lifetime-confirm" onClick={async () => {
    if (await confirm(t("medical.clinical.discard"))) onAction();
  }}>Confirm test action</button>;
}
const router = createBrowserRouter([
  { path: "/confirm-finished", element: <p data-testid="finished">Finished</p> },
  { path: "*", element: <Editor /> },
]);
createRoot(document.getElementById("root")!).render(<StrictMode><I18nProvider><ActionConfirmProvider><RouterProvider router={router} /></ActionConfirmProvider></I18nProvider></StrictMode>);
