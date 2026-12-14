import { useLayoutEffect, useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { LoaderCircle, RotateCcw, SendHorizontal } from "lucide-react";
import { botAiApi, type AgentPreviewMessage, type AgentPreviewResponse } from "../../../api/bots";
import { AgentPreviewExplanation } from "./AgentPreviewExplanation";
import { getApiErrorMessage } from "../../../api/client";
import { Button } from "../../../components/ui/Button";
import { Textarea } from "../../../components/ui/Textarea";
import { useI18n } from "../../../lib/i18n";
import { hasPermission } from "../../../lib/permissions";
import { useActiveBusiness } from "../../../hooks/useBusiness";
import { useAuth } from "../../auth/AuthProvider";
import { useDentalWorkspace } from "../../medical/PatientWorkspaceScope";
import { checkPreviewStep, previewScenarios, previewSteps, type PreviewScenario, type StepResult } from "../previewScenarios";

type ScenarioRun = { kind: PreviewScenario; prompt: string; results: StepResult[]; version: string; previousVersion?: string; previous?: StepResult[]; selectedTime?: string };
type PreviewInput = { request: string; token?: string; isIntake?: boolean; selectedTime?: string; requestedName?: boolean };

export function AIAgentPreview({ botId, version, businessId, blocked, canTest, fillHeight = false }: {
  botId: number; version: string; businessId: number; blocked: boolean; canTest: boolean; fillHeight?: boolean;
}) {
  const { t } = useI18n();
  const { user } = useAuth();
  const { business } = useActiveBusiness();
  const dental = useDentalWorkspace();
  const canOpenServices = hasPermission(user, business?.id, "clinic_services", dental ? "update" : "view");
  const [text, setText] = useState("");
  const [turns, setTurns] = useState<Array<{ request: string; result: AgentPreviewResponse; isIntake: boolean }>>([]);
  const [run, setRun] = useState<ScenarioRun>();
  const lastRuns = useRef<Partial<Record<PreviewScenario, ScenarioRun>>>({});
  const examples = useQuery({ queryKey: ["agent-management-sources", businessId, botId],
    queryFn: () => botAiApi.managementSources(botId), enabled: canTest && !blocked && canOpenServices, select: data => data.example_services });
  const messages: AgentPreviewMessage[] = turns.flatMap(turn => [
    ...(!turn.isIntake ? [{ direction: "inbound" as const, text: turn.request }] : []),
    ...(turn.result.automatic_reply_enabled && turn.result.reply
      ? [{ direction: "outbound" as const, text: turn.result.reply }] : []),
  ]);
  const previousResult = turns.at(-1)?.result;
  const sessionToken = previousResult?.session_token;
  const handedOff = previousResult?.handoff_required === true;
  const bookingResult = turns.filter(turn => turn.result.outcome !== "ignored").at(-1)?.result;
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const savedVersion = useRef(version);
  const preview = useMutation({
    mutationFn: ({ request, token }: PreviewInput & { version: string }) => botAiApi.preview(
      botId, [...messages.slice(sessionToken ? -47 : -14), { direction: "inbound", text: request }], token, sessionToken,
    ),
    onSuccess: (result, { request, isIntake = false, selectedTime, requestedName, version: requestVersion }) => {
      if (requestVersion !== savedVersion.current) return;
      setTurns(current => [...current, { request, result, isIntake }]);
      setText("");
      if (!run || run.results.some(step => !step.passed)) return;
      const step = previewSteps[run.kind][run.results.length];
      if (!step) return;
      const slot = selectedTime ?? run.selectedTime ?? result.booking_selected_at;
      const checked = checkPreviewStep(step, result, slot, requestedName);
      if (!checked) return;
      const comparable = run.results.length > 0 || request === run.prompt;
      const next = { ...run, previous: comparable ? run.previous : undefined, previousVersion: comparable ? run.previousVersion : undefined, prompt: run.results.length === 0 ? request : run.prompt, results: [...run.results, checked], selectedTime: slot };
      if (!checked.passed || next.results.length === previewSteps[run.kind].length) lastRuns.current[run.kind] = next;
      setRun(next);
    },
  });
  const sendPreview = (input: PreviewInput) => preview.mutate({ ...input, version });
  const disabled = blocked || !canTest || preview.isPending || handedOff;
  const intakeToken = bookingResult?.booking_intake_token;
  const resetRef = useRef<HTMLButtonElement>(null);
  const tooLong = Array.from(text.trim()).length > 8000;
  useLayoutEffect(() => {
    if (handedOff && (document.activeElement === document.body || inputRef.current?.closest("section")?.contains(document.activeElement))) {
      resetRef.current?.focus({ preventScroll: true });
    }
  }, [handedOff]);
  const unavailable = !canTest ? t("aiSetup.previewForbidden") : blocked ? t("aiSetup.saveBeforeTest") : "";
  const chooseScenario = (kind: PreviewScenario) => {
    const previous = lastRuns.current[kind];
    const example = kind === "handoff" ? undefined : examples.data?.[kind];
    const prompt = previous?.prompt || (example ? t(`aiAgents.preview.scenario.prompt.${kind}`, { service: example }) : t(`aiSetup.example.${kind}`));
    setTurns([]);
    setRun({ kind, prompt, version, results: [], previous: previous?.results, previousVersion: previous?.version });
    setText(prompt);
    preview.reset();
    inputRef.current?.focus();
  };
  useEffect(() => {
    savedVersion.current = version;
    setTurns([]);
    setRun(undefined);
    setText("");
  }, [version]);
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [turns]);
  return (
    <section className={`flex flex-col gap-3 ${fillHeight ? "min-h-0 flex-1 overflow-y-auto overscroll-contain" : ""}`}>
      <p className="shrink-0 text-xs text-platforma-subtle">{t("aiAgents.preview.savedSimulation")}</p>
        {run && <details open className="max-h-36 shrink-0 overflow-y-auto rounded-control border border-platforma-border px-3 py-2 text-sm" data-testid="agent-scenario-checklist">
          <summary className="platforma-focus-ring cursor-pointer font-semibold">{t(`aiAgents.preview.scenario.${run.kind}`)}
            <span className="ml-2 text-xs font-normal text-platforma-subtle">{t("aiAgents.preview.scenario.progress", {
              passed: run.results.filter(step => step.passed).length, total: previewSteps[run.kind].length,
            })}</span>
          </summary>
          <p className="mt-1 text-xs text-platforma-subtle">{t("aiAgents.comparison.version", { version: run.version })}</p>
          {run.previousVersion && <p className="text-xs text-platforma-subtle">{t("aiAgents.comparison.previous", { version: run.previousVersion })}</p>}
          <p className="text-xs text-platforma-subtle">{t("aiAgents.comparison.lifetime")}</p>
          <ol className="mt-2 space-y-2">
            {previewSteps[run.kind].map((step, index) => {
              const result = run.results[index];
              const previous = run.previous?.[index];
              const changed = previous && result && (previous.passed !== result.passed || previous.outcome !== result.outcome || previous.detail !== result.detail || previous.decision !== result.decision || previous.facts !== result.facts || previous.actions !== result.actions);
              return <li key={step}>
                <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                  <p className="font-medium">{t(`aiAgents.preview.scenario.step.${step}`)}</p>
                  <p className="text-xs text-platforma-subtle">{t(`aiAgents.preview.scenario.${result ? result.passed ? "passed" : "failed" : "pending"}`)}
                    {previous && ` · ${t("aiAgents.preview.scenario.previous", { status: t(`aiAgents.preview.scenario.${previous.passed ? "passed" : "failed"}`) })}`}</p>
                </div>
                {result?.facts && <p className="text-xs text-platforma-subtle">{t("aiAgents.comparison.facts", { facts: result.facts })}</p>}
                {previous && result && <p className="text-xs text-platforma-subtle">{t(
                  previous.actions !== result.actions ? "aiAgents.comparison.action"
                    : previous.facts !== result.facts ? "aiAgents.comparison.data"
                    : previous.decision !== result.decision || previous.outcome !== result.outcome ? "aiAgents.comparison.decision"
                    : changed ? "aiAgents.comparison.wording" : "aiAgents.comparison.same"
                )}</p>}
                {changed && <p className="whitespace-pre-wrap break-words text-xs text-platforma-subtle">{t("aiAgents.preview.scenario.changed", { result: previous.detail || t(`aiAgents.previewOutcome.${previous.outcome}`) })}</p>}
              </li>;
            })}
          </ol>
        </details>}
      <div ref={scrollRef} role="log" aria-label={t("aiSetup.previewTitle")}
        className={`space-y-3 overflow-y-auto overscroll-contain ${fillHeight ? "min-h-0 flex-1" : "max-h-80"}`}>
        {turns.map(({ request, result }, index) => {
          const offer = result.booking_offer;
          const facts = (result.sources || []).filter(item => item.fact === "price");
          const prices = facts.length ? facts : result.price_source ? [{ ...result.price_source, branch_id: undefined }] : [];
          const reply = offer ? offer.intro : result.reply || result.summary;
          return <div key={index} className="space-y-3">
            <div className="border-b border-platforma-border pb-2">
              <p className="text-xs font-semibold text-platforma-subtle">{t("aiAgents.client")}</p>
              <p className="whitespace-pre-wrap break-words text-sm">{request}</p>
            </div>
            <div className="border-b border-platforma-border pb-2 last:border-0">
              <p className="text-sm font-semibold text-platforma-ink">{t(`aiAgents.previewOutcome.${result.outcome || (result.handoff_required ? "handoff" : result.reply ? "reply" : "ignored")}`)}</p>
              {reply && <p className="whitespace-pre-wrap break-words text-sm">{reply}</p>}
              {result.customer_notice && <div className="mt-2 text-sm">
                <p className="text-xs text-platforma-subtle">{t("aiAgents.preview.customerNotice")}</p>
                <p className="whitespace-pre-wrap break-words">{result.customer_notice}</p>
              </div>}
              {prices.map(price => <p key={`${price.id}-${price.branch_id}`} className="mt-2 text-xs text-platforma-subtle">{canOpenServices ?
                <Link to={`/app/business/services?service=${price.id}${price.branch_id ? `&branch=${price.branch_id}` : ""}`} className="platforma-focus-ring inline-flex min-h-9 items-center text-brand-800 underline">{t("aiAgents.preview.priceSource", { service: price.label })}</Link>
                : t("aiAgents.preview.priceSource", { service: price.label })}</p>)}
              {offer && <div className="mt-2 space-y-2">
                <ul className="space-y-1">
                  {offer.options.map((label, optionIndex) => <li key={label}>
                    <Button type="button" size="sm" variant="secondary" disabled={disabled || result !== bookingResult}
                      onClick={() => sendPreview({ request: String(optionIndex + 1), token: offer.token, requestedName: offer.fields.includes("full_name"),
                        selectedTime: label.match(/\d{2}\.\d{2}\.\d{4} \d{2}:\d{2}/)?.[0] })}>{label}</Button>
                  </li>)}
                </ul>
                {offer.fields.length > 0 && <p className="text-xs text-platforma-subtle">{t("aiAgents.preview.intakeNext", {
                  fields: offer.fields.map(field => t(`aiAgents.actions.bookingContactField.${field}`)).join(", "),
                })}</p>}
              </div>}
              <AgentPreviewExplanation result={result} />
            </div>
          </div>;
        })}
      </div>
      <form className="grid min-w-0 w-full shrink-0 gap-2" onSubmit={event => {
        event.preventDefault();
        if (!disabled && !tooLong && text.trim()) {
          const offer = bookingResult?.booking_offer;
          const numericChoice = /^[1-9]\d*$/.test(text.trim()) ? offer?.options[Number(text.trim()) - 1] : undefined;
          sendPreview({ request: text.trim(), token: intakeToken ?? offer?.token, isIntake: Boolean(intakeToken),
            requestedName: offer?.fields.includes("full_name"), selectedTime: numericChoice?.match(/\d{2}\.\d{2}\.\d{4} \d{2}:\d{2}/)?.[0] });
        }
      }}>
        {!turns.length && <div className="grid gap-1">
          {previewScenarios.map(scenario => (
            <button key={scenario} type="button" disabled={disabled}
              className="platforma-focus-ring min-h-7 rounded-control px-2 py-1 text-left text-xs leading-4 text-platforma-subtle hover:bg-surface-hover active:bg-surface-muted disabled:cursor-not-allowed disabled:text-disabled-content"
              onClick={() => chooseScenario(scenario)}>
              {t(`aiAgents.preview.scenario.${scenario}`)}
            </button>
          ))}
        </div>}
        {unavailable && <p className="text-xs text-platforma-subtle" role="status">{unavailable}</p>}
        {handedOff && <p className="text-xs text-platforma-subtle" role="status">{t("aiAgents.preview.handoffPaused")}</p>}
        {preview.error && <p className="text-xs text-platforma-danger" role="alert">{getApiErrorMessage(preview.error)}</p>}
        {(tooLong || text.length >= 1900) && <p role="status" className="text-xs text-platforma-subtle">{t("aiAgents.preview.limit")}</p>}
        <div className="flex min-w-0 items-end gap-2">
          <div className="min-w-0 flex-1">
            <Textarea ref={inputRef} className="block !min-h-11 max-h-40 py-2" rows={1} label={t("aiAgents.previewMessage")}
              value={text} readOnly={preview.isPending} aria-invalid={tooLong} disabled={blocked || !canTest || handedOff} onChange={event => setText(event.target.value)} />
          </div>
          <Button type="submit" className="min-h-11 shrink-0 px-2 sm:px-3" disabled={disabled || tooLong || !text.trim()} aria-busy={preview.isPending || undefined}
            aria-label={t("aiSetup.testReply")} title={t("aiSetup.testReply")}>
            {preview.isPending ? <LoaderCircle size={18} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <SendHorizontal size={18} aria-hidden="true" />}
            <span className="hidden sm:inline">{t("aiAgents.preview.check")}</span>
          </Button>
          {turns.length > 0 && <Button ref={resetRef} type="button" className="h-[44px] min-h-[44px] w-[44px] shrink-0 p-0" variant="secondary" disabled={preview.isPending}
            aria-label={t("aiSetup.resetTest")} title={t("aiSetup.resetTest")}
            onClick={() => { setTurns([]); setRun(undefined); setText(""); preview.reset(); inputRef.current?.focus(); }}><RotateCcw size={16} aria-hidden="true" /></Button>}
        </div>
        <p className="text-xs text-platforma-subtle">{t("aiAgents.preview.noDelivery")}</p>
      </form>
    </section>
  );
}
