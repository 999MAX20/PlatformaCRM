import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { Mic, ArrowUp, Check, History, Link2, LoaderCircle, Minus, PanelRightOpen, Pencil, Square, SquarePen, X } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { crmCardsApi } from "../../api/crmCards";
import type { FormyChoice, VoiceCardReference } from "../../api/aiConversations";
import { speechApi, type SpeechStatus } from "../../api/speech";
import { SpeechStreamError } from "../../api/speechStream";
import { useNotification } from "../../components/notifications/NotificationProvider";
import { Button } from "../../components/ui/Button";
import { Textarea } from "../../components/ui/Textarea";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { appErrorNoticeTone, StatusNotice } from "../../components/ui/StatusNotice";
import { useRecoveryDelay } from "../../components/actions/useRecoveryDelay";
import { useI18n } from "../../lib/i18n";
import { canOpenFormy, hasPermission, patientCardActions, stockSources } from "../../lib/permissions";
import { useAuth } from "../auth/AuthProvider";
import { VoiceWaveform } from "./VoiceWaveform";
import { VoiceTurnResult } from "./VoiceTurnResult";
import { FormyList, FormyListContext } from "./FormyList";
import { ScheduleRows } from "./FormySchedule";
import { FormyMessageTime } from "./FormyMessageTime";
import { formyRecoveryTopic } from "./formyTurnRecovery";
import { getRouteTitle, merchantRoutePermission, routeMetadata } from "../../app/routeMetadata";
import { useVoiceRecorder } from "./useVoiceRecorder";
import { useVoicePreferences } from "./useVoicePreferences";
import { useVoiceConversation } from "./useVoiceConversation";
import type { Id } from "../../types";
import { branchIdFromSearch, voiceCardContext } from "./context";
import { speechFailure } from "./speechFailure";
import { useLiveSpeech } from "./useLiveSpeech";
import { prepareVoiceAudio, type VoiceAudio } from "./audio";
import { formyVoiceText } from "./formyVoiceText";
import { formyCommandText, formyNavigation, openFormyDestination, type FormyNavigation } from "./formyNavigation";

import { formyCommand } from "./navigationCommand";
import { formyWorkspaceCopy, formyWorkspacePath } from "./formyWorkspace";
import { formyStarters } from "./formyStarters";
import { runFormyCommand, type FormyCommandResult } from "./formyCommands";
import { listFollowUp, resolveListFollowUp, type FollowUp } from "./formyListFollowUp";
import { FormyPrevisitSummary } from "./FormyPrevisitSummary";
import { AssistantPreparationCard } from "./AssistantPreparationCard";
import { FormyHeadGaps, FormyHeadQueue } from "./FormyHeadQueue";
import { FormyWorkspaceCard } from "./FormyWorkspaceCard";
import { FormyFollowUpCard } from "./FormyFollowUpCard";
import { FormyGuideMarker, FormyPageGuideCard } from "./FormyPageGuide";
import { inspectFormyPage, isCurrentGuideTarget, pageGuideCommand, type PageGuide } from "./pageGuideContext";
import { useDentalWorkspace, usePatientRoute } from "../medical/PatientWorkspaceScope";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { formatFormyDate, formatFormyDatesInText } from "./formyDates";
import { patientSectionPath } from "../clients/patientSections";
import { canUseLearningTopic, clinicSetupPath, formyHelpTopic, learningTopicPath, learningTopics, type LearningTopic } from "./learningCatalog";

export type FormyActivity =
  | { kind: "recording" | "transcribing" | "working" | "failed"; target?: string }
  | { kind: "ready" | "review" | "clarify"; target: string };

type FloatingControls = {
  active: boolean;
  docked: boolean;
  showMicrophone: boolean;
  voiceRequested: boolean;
  checkingSpeech: boolean;
  speechStatusFailed: boolean;
  takeVoiceAudio: () => VoiceAudio | undefined;
  requestVoice: () => void;
  cancelVoiceRequest: () => void;
  onClose: () => void;
  onMinimize: () => void;
  onExpand: () => void;
  onSend: () => void;
  onActivity: (activity: FormyActivity | null) => void;
};
function clinicStamp(value: string, timeZone: string) {
  const [clock, day] = formatFormyDate(value, timeZone).split(" ");
  return day ? day.split(".").reverse().join("-") + "T" + clock : value;
}

type LocalAnswer = { topic: LearningTopic } | { result: Exclude<FormyCommandResult, { path: string }> } | { guide: PageGuide };
type LocalExchange = LocalAnswer & { question: string; afterSequence: number; id: string; sentAt: string };
type RecordingContext = { scope: string; entity?: VoiceCardReference; branch?: number };

type VoicePanelStatus = Pick<SpeechStatus, "business" | "medical_role"> & Partial<Pick<SpeechStatus, "ready" | "realtime_ready" | "synthesis_ready">>;

export function VoicePanel({ userId, status, currentEntity, currentBranch, initialConversation, floating, workspace, onConversationSent }: { userId: Id; status: VoicePanelStatus; currentEntity?: ReturnType<typeof voiceCardContext>; currentBranch?: number; initialConversation?: string; floating?: FloatingControls; workspace?: boolean; onConversationSent?: (id: string) => void }) {
  const { t, language } = useI18n(); const { user } = useAuth();
  const navigate = useNavigate();
  const workspaceCopy = formyWorkspaceCopy[language];
  const notify = useNotification();
  function openCrm(path: string, kind: string) {
    navigate(path);
    // On phones the compact composer otherwise stays over the queue's first action.
    if (kind === "receptionQueue" && window.matchMedia("(max-width: 767px)").matches) floating?.onClose();
    if (kind === "bookPatient") return;
    notify({ message: kind === "calendar" ? workspaceCopy.calendar : kind === "patient" ? workspaceCopy.patient : workspaceCopy.opened, tone: "success" });
  }
  const location = useLocation();
  const patientPath = usePatientRoute();
  const dental = useDentalWorkspace();
  const capability = user?.capabilities?.[String(status.business)];
  // Until speech status resolves, the widget only knows the business, not the user's role.
  const resolvingRole = Boolean(floating && status.ready === undefined && !floating.speechStatusFailed);
  const dentalSetup = capability?.business_type === "dentistry" && capability.profile?.key === "dentistry";
  const dentalBooking = dentalSetup && capability.modules.clients === true && capability.modules.appointments === true;
  const { business } = useActiveBusiness();
  const { preferences } = useVoicePreferences(userId);
  const recorder = useVoiceRecorder();
  const live = useLiveSpeech(status.business);
  const [liveActive, setLiveActive] = useState(false);
  const [liveFailed, setLiveFailed] = useState(false);
  const chat = useVoiceConversation(userId, status.business, initialConversation);
  const redactions = chat.turns.filter(turn => turn.redacted).map(turn => turn.id).join(",");
  const widget = Boolean(floating);
  const widgetOpen = floating?.active;
  const callbackNavigation = useRef<{ turn: Id; location: string } | null>(null);
  const sentTurn = chat.send.data?.turnId;
  useEffect(() => {
    const pending = callbackNavigation.current;
    const latest = chat.latest;
    if (!pending || !latest || latest.id !== pending.turn || ["preparing", "executing"].includes(latest.status)) return;
    callbackNavigation.current = null;
    const conversation = latest.callback_workflow?.conversation_id;
    if (widgetOpen && conversation && pending.location === location.key && !latest.redacted) {
      const path = `/app/conversations/${conversation}`;
      if (location.pathname !== path) navigate(path);
    }
  }, [chat.latest, sentTurn, widgetOpen, location.key, location.pathname, navigate]);
  const scrollArea = useRef<HTMLDivElement>(null);
  const replies = useRef<HTMLDivElement>(null);
  const followReplies = useRef(true);
  useLayoutEffect(() => {
    const viewport = scrollArea.current;
    const content = replies.current;
    if (!widgetOpen || !viewport || !content) return;

    followReplies.current = true;
    function fit() {
      if (!viewport || !content) return;
      viewport.style.setProperty("--formy-replies-height", `${content.offsetHeight}px`);
      if (followReplies.current) {
        const last = content.querySelector<HTMLElement>("article:last-child");
        const tall = last && last.offsetHeight > viewport.clientHeight && !last.hasAttribute("data-pending");
        if (tall && viewport.clientHeight) {
          viewport.scrollTop += last.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 8;
          followReplies.current = false;
        } else viewport.scrollTop = viewport.scrollHeight;
      }
    }
    const observer = new ResizeObserver(fit);
    observer.observe(content);
    observer.observe(viewport);
    fit();
    return () => observer.disconnect();
  }, [widgetOpen, chat.selected]);
  const composerId = useId();
  const [recorded, setRecorded] = useState<Blob | null>(null);
  const [unsent, setUnsent] = useState<string | null>(null);
  const [text, setText] = useState(""); const [transcribing, setTranscribing] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const contextKey = `${location.key}:${status.business}:${currentBranch ?? ""}:${currentEntity?.entity ?? ""}:${currentEntity?.id ?? ""}`;
  const [consentedContext, setConsentedContext] = useState("");
  const includeContext = Boolean(currentEntity && consentedContext === contextKey);
  const selectedContext = includeContext ? currentEntity : undefined;
  const recordingContext = useRef<RecordingContext | null>(null);
  const latestContextKey = useRef(contextKey);
  latestContextKey.current = contextKey;
  const appointmentId = currentEntity?.entity === "appointments" ? currentEntity.id : undefined;
  const canReadAppointment = hasPermission(user, status.business, "appointments", "view");
  const appointmentCard = useQuery({
    queryKey: ["crm-card", "appointment", appointmentId, status.business, userId],
    enabled: appointmentId !== undefined && canReadAppointment,
    queryFn: ({ signal }) => crmCardsApi.get({ type: "appointment", id: appointmentId!, business: status.business }, signal),
    retry: false,
  });
  const contextAppointment = canReadAppointment && appointmentCard.isSuccess ? appointmentCard.data.appointment : undefined;
  const appointmentLabel = contextAppointment && [appointmentCard.data?.client?.full_name || contextAppointment.client_name,
    formatFormyDate(contextAppointment.start_at, business?.timezone || "UTC")].filter(Boolean).join(" · ");
  const contextLabel = currentEntity && (currentEntity.entity === "appointments"
    ? canReadAppointment && (appointmentLabel ? t("voice.contextAppointment", { appointment: appointmentLabel }) : t("voice.contextOpenAppointment"))
    : t("voice.context", { entity: t(`aiWorkflow.source.${currentEntity.entity}`) }));
  const [commandBusy, setCommandBusy] = useState(false);
  const [helpTopic, setHelpTopic] = useState<LearningTopic>();
  const [pageGuide, setPageGuide] = useState<PageGuide>();
  const [guideTarget, setGuideTarget] = useState<HTMLElement | null>(null);
  const [guideTargetMissing, setGuideTargetMissing] = useState(false);
  const [commandResult, setCommandResult] = useState<{ key: string; result: Exclude<FormyCommandResult, { path: string }> }>();
  const [localExchanges, setLocalExchanges] = useState<LocalExchange[]>([]);
  const [pendingQuestion, setPendingQuestion] = useState<{ message: string; sequence: number; remote: boolean; sentAt: string } | null>(null);
  const seenAccessRevision = useRef(chat.accessRevision);
  const [accessNotice, setAccessNotice] = useState(false);
  const visiblePending = pendingQuestion && (!pendingQuestion.remote || !chat.turns.some(turn =>
    !turn.redacted && turn.sequence > pendingQuestion.sequence && turn.message === pendingQuestion.message)) ? pendingQuestion : null;
  const commandRequest = useRef<AbortController | null>(null);
  const backgroundReport = useRef(false);
  const activeLocation = useRef(location.key);
  activeLocation.current = location.key;
  const finishSend = (sent: { id: string; turnId: Id; presentation?: "visit_report" | "schedule" | null } | undefined) => {
    if (!sent || activeLocation.current !== location.key) return;
    if (widget) callbackNavigation.current = { turn: sent.turnId, location: location.key };
    if (onConversationSent) onConversationSent(sent.id);
    else if (!widget && sent.presentation === "visit_report") navigate(formyWorkspacePath(sent.id));
  };
  const visibleCommandResult = commandResult?.key === location.key ? commandResult.result : undefined;
  const localAnswer = Boolean(visibleCommandResult || helpTopic || pageGuide);
  const draftCommand = chat.history.isError ? formyCommandText(text) : "";
  const canSendText = Boolean(text.trim() && !commandBusy && !chat.busy &&
    (!chat.history.isError || pageGuideCommand(draftCommand) || formyNavigation(draftCommand, t) || formyCommand(draftCommand, dentalSetup)
      || formyHelpTopic(draftCommand, dentalBooking, dentalSetup)));
  useEffect(() => {
    activeLocation.current = location.key;
    setConsentedContext("");
    if (recordingContext.current && recordingContext.current.scope !== contextKey) cancelAudio();
    setCommandBusy(false);
    setAccessNotice(false);
    setHelpTopic(undefined);
    return () => { activeLocation.current = ""; commandRequest.current?.abort(); commandRequest.current = null; };
  }, [location.key, contextKey]);
  useLayoutEffect(() => {
    if (seenAccessRevision.current !== chat.accessRevision) {
      seenAccessRevision.current = chat.accessRevision;
      // Purge sensitive content even when the denied response races the command.
      // Keep only a local explanation. Never restore the original query or a stale result.
      if (commandRequest.current || commandBusy || pendingQuestion || visibleCommandResult) setAccessNotice(true);
    }
    commandRequest.current?.abort();
    commandRequest.current = null;
    setCommandBusy(false);
    setCommandResult(undefined);
    setPageGuide(undefined);
    setGuideTarget(null);
    setGuideTargetMissing(false);
    setLocalExchanges([]);
    setPendingQuestion(null);
  }, [user, userId, status.business, location.key, contextKey, currentBranch, chat.accessRevision, redactions]);
  function rememberLocal(question: string, answer: LocalAnswer, sentAt: string) {
    if (!widget) return;
    const exchange = { ...answer, question, sentAt, afterSequence: chat.latest?.sequence ?? 0, id: crypto.randomUUID() };
    setLocalExchanges(previous => [...previous, exchange]);
  }
  useEffect(() => {
    if (!guideTarget) return;
    const timeout = window.setTimeout(() => setGuideTarget(null), 18000);
    return () => window.clearTimeout(timeout);
  }, [guideTarget]);
  function pointToGuideTarget(element: HTMLElement, focus: boolean) {
    if (!isCurrentGuideTarget(element)) {
      setGuideTarget(null);
      setGuideTargetMissing(true);
      return;
    }
    setGuideTargetMissing(false);
    const dockPanel = document.querySelector('.formy-dock-panel:not([hidden])');
    const overlaps = dockPanel && dockPanel.getBoundingClientRect().left < element.getBoundingClientRect().right
      && window.matchMedia("(max-width: 767px)").matches;
    if (overlaps && !focus) return;
    if (overlaps) floating?.onClose();
    setGuideTarget(element);
    element.scrollIntoView({ block: "center", inline: "nearest",
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    if (focus && element.tabIndex >= 0 && !element.matches(":disabled, [aria-disabled='true']")) {
      window.requestAnimationFrame(() => {
        if (isCurrentGuideTarget(element)) element.focus({ preventScroll: true });
      });
    }
  }
  function renderPageGuide(guide: PageGuide) {
    return <FormyPageGuideCard guide={guide} active={guideTarget} onPoint={element => {
      if (element === guideTarget) setGuideTarget(null);
      else pointToGuideTarget(element, true);
    }} />;
  }
  function clearClinicalSummaries() {
    const clinicalSummary = (answer: FormyCommandResult) =>
      "previsit" in answer || "preparation" in answer || "headQueue" in answer || "headGaps" in answer || "office" in answer;
    setCommandResult(current => current && clinicalSummary(current.result) ? undefined : current);
    setLocalExchanges(previous => previous.filter(exchange => !("result" in exchange && clinicalSummary(exchange.result))));
  }
  const [speechError, setSpeechError] = useState<unknown>(null);
  const speechIssue = useMemo(() => speechFailure(speechError), [speechError]);
  const speechRetryDelay = useRecoveryDelay(speechIssue.error);
  const abort = useRef<AbortController | null>(null); const textInput = useRef<HTMLTextAreaElement>(null);
  const audioCancel = useRef<HTMLButtonElement>(null);
  const hadAudioControls = useRef(false);
  const stopping = useRef(false);
  const starting = useRef<number | null>(null);
  const audioGeneration = useRef(0);
  const [voiceStartNotice, setVoiceStartNotice] = useState<"unavailable" | "recordWhenReady" | null>(null);
  useEffect(() => () => { abort.current?.abort(); }, []);
  function cancelAudio() { recordingContext.current = null; audioGeneration.current++; live.cancel(); setLiveActive(false); setLiveFailed(false); recorder.cancel(); abort.current?.abort(); abort.current = null; stopping.current = false; setTranscribing(false); setRecorded(null); setSpeechError(null); }
  useLayoutEffect(() => { cancelAudio(); }, [location.key, contextKey, currentBranch, chat.accessRevision]);
  useLayoutEffect(() => {
    if (chat.accessRevision) {
      callbackNavigation.current = null;
      setHelpTopic(undefined);
      setConsentedContext("");
      setUnsent(null);
    }
  }, [chat.accessRevision]);
  async function startRecording(prepared?: VoiceAudio) {
    const generation = audioGeneration.current;
    if (starting.current === generation) { prepared?.close(); return; }
    starting.current = generation;
    recordingContext.current = { scope: contextKey, entity: selectedContext, branch: currentBranch };
    let input = prepared ?? prepareVoiceAudio(status.realtime_ready ? 16000 : undefined);
    if (status.realtime_ready && input && input.context.sampleRate !== 16000) {
      input.close();
      input = prepareVoiceAudio(16000);
    }
    const startCapture = (onChunk?: (samples: Float32Array) => void) => {
      const active = input;
      input = undefined;
      return recorder.start(preferences.device, false, onChunk, active);
    };
    try {
      setError(null); setSpeechError(null); setLiveFailed(false);
      if (!status.realtime_ready) { await startCapture(); return; }
      const stream = await live.start(preferences.language, cause => {
        recorder.cancel(); setLiveActive(false); setTranscribing(false); setSpeechError(cause); setLiveFailed(true);
      });
      if (!stream || generation !== audioGeneration.current) return;
      setLiveActive(true);
      const started = await startCapture(stream.send);
      if (generation !== audioGeneration.current) return;
      if (!started) { live.cancel(); setLiveActive(false); }
    } finally {
      input?.close();
      if (starting.current === generation) starting.current = null;
    }
  }
  async function submit(message: string) {
    setUnsent(message);
    const id = await chat.send.mutateAsync({ message, currentEntity: selectedContext, currentBranch });
    setUnsent(null); setText("");
    finishSend(id);
  }
  async function submitCommand(command: NonNullable<ReturnType<typeof formyCommand>> | FormyNavigation | FollowUp, message: string, sentAt: string) {
    const kind = "destination" in command ? command.destination : command.kind;
    backgroundReport.current = kind === "todayTasks" || kind === "overdueTasks";
    if (kind === "previsit" || kind === "assistantPreparation" ||
        kind === "headDocumentQueue" || kind === "headDocumentGaps") clearClinicalSummaries();
    if (kind === "followUpStatus") setLocalExchanges(previous => previous.filter(exchange =>
      !("result" in exchange && "office" in exchange.result && exchange.result.office.kind === "followUpStatus")));
    if (kind === "personalKpi" || kind === "personalKpiAllocated") {
      setCommandResult(undefined);
      setLocalExchanges(previous => previous.filter(exchange => !("result" in exchange && "office" in exchange.result &&
        (exchange.result.office.kind === "personalKpi" || exchange.result.office.kind === "personalKpiAllocated"))));
    }
    if (kind === "profitSummary" || kind === "stockQuality") {
      setCommandResult(undefined);
      setLocalExchanges(previous => previous.filter(exchange =>
        !("result" in exchange && "office" in exchange.result && exchange.result.office.kind === kind)));
    }
    const controller = new AbortController();
    commandRequest.current = controller;
    setCommandBusy(true);
    const key = location.key;
    let branch = currentBranch;
    if (kind === "stockQuality" && location.pathname === "/app/business/stock") {
      const search = new URLSearchParams(location.search);
      branch = search.has("branch") ? branchIdFromSearch(location.search) ?? 0 : undefined;
    }
    if (kind === "profitSummary" && location.pathname === "/app/finance/profit-loss") {
      branch = branchIdFromSearch(location.search);
    }
    try {
      const input: Parameters<typeof runFormyCommand>[1] = {
        business: status.business, userId, zone: business?.timezone || "UTC", context: currentEntity,
        branch,
        internalStock: stockSources(user, status.business).internal,
        dental, dentalBooking, medical: capability?.modules?.medical_records === true, medicalWorkspace: capability?.medical_workspace,
        allowed: (resource, action) => hasPermission(user, status.business, resource, action),
        patientPath,
        clinicSetupPath: topic => clinicSetupPath(topic, user, status.business),
      };
      const result = "destination" in command ? await openFormyDestination(command, {
        business: status.business, context: currentEntity, patientPath, signal: controller.signal,
        patientAccess: patientCardActions(user, status.business), medical: capability?.modules?.medical_records === true,
        allowed: (resource, action) => hasPermission(user, status.business, resource, action),
      }) : command.kind === "listFollowUp"
        ? await resolveListFollowUp(command, chat.selected, input, controller.signal)
        : await runFormyCommand(command, input, controller.signal);
      if (controller.signal.aborted || activeLocation.current !== key) return;
      if ("path" in result) {
        setText("");
        setUnsent(null);
        openCrm(result.path, kind);
      } else {
        setCommandResult({ key, result });
        rememberLocal(message, { result }, sentAt);
        if (!("message" in result) || widget && ["noTasks", "noToday", "noVisits", "noUpcoming"].includes(result.message)) setText("");
      }
    } catch (cause) {
      if (!controller.signal.aborted && activeLocation.current === key) {
        setError(cause);
        if (widget) setText(draft => draft || message);
      }
    } finally {
      if (commandRequest.current === controller) {
        commandRequest.current = null;
        setCommandBusy(false);
        setPendingQuestion(null);
        if (widget && controller.signal.aborted && activeLocation.current === key) setText(draft => draft || message);
      }
    }
  }
  async function stop() {
    if (stopping.current) return;
    const context = recordingContext.current;
    if (!context || context.scope !== latestContextKey.current) { cancelAudio(); return; }
    stopping.current = true;
    const controller = new AbortController(); abort.current = controller;
    setTranscribing(true); setError(null); setSpeechError(null);
    try {
      const audio = recorded || await recorder.stop();
      if (!audio || controller.signal.aborted || context.scope !== latestContextKey.current) return;
      let transcript: string;
      if (liveActive && live.session.current) {
        transcript = await live.session.current.finish();
      } else {
        setRecorded(audio);
        const entity = context.entity;
        const speechContext = entity && entity.entity !== "leads" ? { entity: entity.entity, id: entity.id } : undefined;
        const result = await speechApi.transcribe(status.business, audio, preferences.language, controller.signal, speechContext);
        transcript = result.text;
      }
      if (controller.signal.aborted || context.scope !== latestContextKey.current) return;
      setRecorded(null); setTranscribing(false);
      setLiveActive(false);
      const message = formyVoiceText(transcript);
      if (!message) throw new SpeechStreamError("no_speech");
      if (!sendMessage(message, context)) setText(message);
    } catch (cause) {
      if (!controller.signal.aborted) {
        setSpeechError(cause);
        if (!speechFailure(cause).retryable) setRecorded(null);
      }
    }
    finally { if (abort.current === controller) { stopping.current = false; abort.current = null; if (!controller.signal.aborted) setTranscribing(false); } }
  }
  recorder.limitCallback.current = () => { void stop(); };
  useEffect(() => { if (recorder.error && liveActive) { live.cancel(); setLiveActive(false); setLiveFailed(true); } }, [recorder.error, liveActive]);
  const audioBusy = recorder.state !== "idle" || transcribing || live.connecting;
  const voiceRequested = Boolean(floating?.voiceRequested);
  const showAudioControls = audioBusy || Boolean(recorded) || voiceRequested;
  useEffect(() => {
    const hasAudioControls = showAudioControls;
    if ((hasAudioControls || hadAudioControls.current) && document.activeElement === document.body) {
      (hasAudioControls ? audioCancel.current : textInput.current)?.focus({ preventScroll: true });
    }
    hadAudioControls.current = hasAudioControls;
  }, [showAudioControls, recorder.state, transcribing]);
  const canExecute = (dental && canOpenFormy(user, business)) ||
    (hasPermission(user, status.business, "ai_pipeline", "approve") && hasPermission(user, status.business, "ai_pipeline", "execute"));
  const showResult = !audioBusy && !recorded && !commandBusy && !visibleCommandResult && !helpTopic && !chat.send.isPending && chat.latest && !chat.history.isError;
  const waiting = voiceRequested || transcribing || live.connecting || recorder.state === "requesting" || commandBusy || chat.busy || chat.history.isLoading;
  const failed = Boolean(error || speechError || recorder.error ||
    (!localAnswer && (chat.send.error || chat.action.error || chat.history.error || chat.latest?.status === "failed")));
  const settled = showResult && ["completed", "cancelled"].includes(chat.latest!.status);
  const discarded = chat.latest?.status === "cancelled" && chat.latest.actions.length > 0 && chat.latest.actions.every(action => action.status === "rejected");
  const timeZone = business?.timezone || "UTC";
  const firstLine = formatFormyDatesInText(chat.latest?.response.split("\n")[0] || "", timeZone);
  const summary = settled ? chat.latest!.status === "cancelled" ? t(discarded ? "voice.proposalDiscarded" : "agentChat.status.cancelled")
    : chat.latest!.actions.length ? t("voice.completed") : `${firstLine.slice(0, 240)}${firstLine.length > 240 ? "…" : ""}` : "";
  const recoveryTopic = showResult ? formyRecoveryTopic(chat.latest!, location.pathname) : undefined;
  const recoveryAccess = recoveryTopic ? merchantRoutePermission(recoveryTopic) : undefined;
  const recoveryPath = recoveryTopic ? patientPath(routeMetadata[recoveryTopic].path) : undefined;
  const recoveryLink = recoveryTopic && recoveryPath && recoveryPath !== location.pathname && recoveryAccess?.resource
    && hasPermission(user, status.business, recoveryAccess.resource, recoveryAccess.permissionAction || "view")
    ? { to: recoveryPath, label: t(recoveryTopic === "clients" && dental ? "medical.roles.resource.medical_patients" : routeMetadata[recoveryTopic].label) }
    : undefined;
  const speechConversation = status.synthesis_ready ? chat.selected : undefined;
  const [bookingWindowForText, setBookingWindowForText] = useState(false);
  const pendingReview = widget && chat.latest?.status === "awaiting_confirmation" && !chat.send.isPending && !chat.history.isError;
  const result = (showResult || pendingReview) && <VoiceTurnResult turn={chat.latest!} timeZone={timeZone} busy={chat.action.isPending || chat.busy || audioBusy || commandBusy} canExecute={canExecute} compact={widget}
    speechConversation={speechConversation} speechVisible={widgetOpen !== false}
    recoveryOnly={workspace && chat.latest!.status === "failed"}
    recoveryLink={recoveryLink}
    onShiftSource={floating?.onClose}
    onChoice={(label, option) => { sendMessage(label, undefined, { turn: chat.latest!.id, option }); }}
    showBookingWindow={floating?.docked === true && bookingWindowForText}
    businessId={status.business}
    onAction={kind => chat.action.mutate({ kind, turn: chat.latest! })} />;
  const stateLabel = recorder.state === "recording" ? t("voice.listening") : transcribing ? t("voice.transcribing")
    : live.connecting || recorder.state === "requesting" ? t("voice.requesting") : waiting ? t("voice.formyThinking")
      : failed ? t("voice.formyError") : summary || (showResult ? t("voice.review") : t("voice.formyReady"));
  const publishActivity = floating?.onActivity;
  const latest = chat.latest?.redacted ? undefined : chat.latest;
  const currentTurn = latest && (latest.id === chat.send.data?.turnId || latest.id === chat.action.variables?.turn.id) ? latest : undefined;
  const localTarget = localAnswer ? localExchanges.at(-1)?.id : undefined;
  const needsReview = latest?.status === "awaiting_confirmation" && canExecute &&
    latest.actions.some(action => action.status === "suggested");
  const activityKind = recorder.state === "recording" ? "recording" : transcribing ? "transcribing"
    : commandBusy || chat.busy ? "working"
      : error || speechError || recorder.error || chat.send.error || chat.action.error || currentTurn?.status === "failed" ? "failed"
        : localTarget ? "ready" : needsReview ? "review" : currentTurn?.status === "clarifying" ? "clarify"
          : currentTurn?.status === "completed" ? "ready" : null;
  const matchingTurn = activityKind === "review" ? latest : currentTurn;
  const activityTarget = activityKind === "ready" && localTarget ? localTarget
    : (activityKind === "ready" || activityKind === "review" || activityKind === "clarify" || matchingTurn?.status === "failed") && matchingTurn
      ? String(matchingTurn.id) : undefined;
  useEffect(() => {
    if (!publishActivity) return;
    if (activityKind === "ready" || activityKind === "review" || activityKind === "clarify") {
      publishActivity(activityTarget ? { kind: activityKind, target: activityTarget } : null);
    } else {
      publishActivity(activityKind ? { kind: activityKind, target: activityTarget } : null);
    }
  }, [publishActivity, activityKind, activityTarget]);
  const voiceReady = status.ready || status.realtime_ready;
  const historyLoading = chat.history.isLoading || chat.history.isError && chat.history.isFetching;
  const voiceBlocked = chat.busy || commandBusy || Boolean(unsent);
  useLayoutEffect(() => {
    if (widgetOpen === false) {
      cancelAudio();
      if (!backgroundReport.current) commandRequest.current?.abort();
      clearClinicalSummaries();
    }
  }, [widgetOpen]);
  useEffect(() => {
    if (!floating || !widgetOpen || !voiceRequested) return;
    setVoiceStartNotice(null);
    if (floating.checkingSpeech || floating.speechStatusFailed || historyLoading) return;
    const prepared = floating.takeVoiceAudio();
    if (!voiceReady) setVoiceStartNotice("unavailable");
    else if (voiceBlocked) setVoiceStartNotice("recordWhenReady");
    else if (!chat.history.isError) { void startRecording(prepared); return; }
    prepared?.close();
  }, [widgetOpen, voiceRequested, floating?.checkingSpeech, floating?.speechStatusFailed,
    historyLoading, voiceReady, voiceBlocked, chat.history.isError]);
  const resultShowsFailure = showResult && chat.latest!.status === "failed";

  function renderHelp(helpTopic: LearningTopic) {
    const lesson = dentalBooking && helpTopic === "booking" ? "medical.formy.bookingHelp"
      : dentalBooking && helpTopic === "calendar" ? "voice.learn.dentalCalendar" : `voice.learn.body.${helpTopic}`;
    return canUseLearningTopic(helpTopic, user, status.business) && <div className="space-y-2">
      <p role="status">{t(lesson)}</p>
      <Button variant="secondary" onClick={() => {
        const path = patientPath(learningTopicPath(helpTopic));
        const target = learningTopics[helpTopic].target;
        if (helpTopic === "booking") {
          if (location.pathname !== path || new URLSearchParams(location.search).get("create") !== "1") openCrm(`${path}?create=1`, "help");
          return;
        }
        if (location.pathname === path && target) {
          const element = Array.from(document.querySelectorAll<HTMLElement>(target)).find(item => item.getClientRects().length > 0);
          if (element) {
            if (!element.hasAttribute("tabindex") && element.tabIndex < 0) element.setAttribute("tabindex", "-1");
            element.focus();
            element.scrollIntoView({ block: "nearest" });
            return;
          }
        }
        if (location.pathname !== path) openCrm(path, "help");
      }}>{t("voice.learn.show")}</Button>
    </div>;
  }
  function renderCommand(answer: Exclude<FormyCommandResult, { path: string }>): React.ReactNode {
    if ("repeatList" in answer) return <p role="status">{t("voice.list.choice")}</p>;
    if ("filteredVisits" in answer) return renderCommand(answer.filteredVisits);
    if ("filtered" in answer) return answer.filtered.length ? <section className="space-y-2">
      <p role="status">{t("voice.list.title")} · {answer.filtered.length}</p>
      <ScheduleRows rows={answer.filtered} total={answer.filtered.length} groupDates />
    </section> : <p role="status">{t("voice.command.noVisits")}</p>;
    if ("suggestions" in answer) {
      if (resolvingRole) return <p role="status">{t("voice.formyThinking")}</p>;
      const items = formyStarters(user, status, dentalBooking, currentEntity?.entity === "appointments");
      return <section className="space-y-1"><p className="font-medium">{t(items.length ? "voice.list.commands" : "voice.list.none")}</p>
        {items.map(key => <Button key={key} variant="ghost" disabled={chat.busy || commandBusy || audioBusy}
          className="h-auto min-h-9 w-full justify-start whitespace-normal text-start text-brand-700"
          onClick={() => sendMessage(t(key))}>{t(key)}</Button>)}</section>;
    }
    return "message" in answer
      ? <p role="status">{t(`voice.command.${answer.message}`)}</p>
      : "previsit" in answer ? <FormyPrevisitSummary brief={answer.previsit} timeZone={timeZone} onOpenSource={floating?.onClose} />
      : "preparation" in answer ? <AssistantPreparationCard briefing={answer.preparation} timeZone={timeZone} onOpenSource={floating?.onClose} />
      : "headQueue" in answer ? <FormyHeadQueue queue={answer.headQueue} timeZone={timeZone} onOpenSource={floating?.onClose} />
      : "headGaps" in answer ? <FormyHeadGaps summary={answer.headGaps} timeZone={timeZone} onOpenSource={floating?.onClose} />
      : "office" in answer ? <FormyWorkspaceCard result={answer.office} timeZone={timeZone} onOpenSource={floating?.onClose} />
      : "followUp" in answer ? <FormyFollowUpCard draft={answer.followUp} busy={commandBusy || chat.busy}
        onStatus={() => { sendMessage(t("voice.followUp.status")); }} />
      : "clinical" in answer ? <section className="space-y-2">
        <p role="status">{t(`medical.formy.${answer.clinical}`, { revision: answer.revision ?? 0 })}</p>
        {!!answer.fields?.length && <ul className="list-disc space-y-1 pl-5">{answer.fields.map(field => <li key={field}>{t(field)}</li>)}</ul>}
        {answer.href && answer.label && <Button variant="secondary" onClick={() => openCrm(answer.href!, "help")}>{t(answer.label)}</Button>}
      </section> : "patients" in answer ? <section aria-label={workspaceCopy.choose} className="space-y-2">
        <p role="status">{workspaceCopy.choose}</p>
        <FormyList>{answer.patients.map(patient => <li key={patient.id}>
          <Button className="h-auto whitespace-normal text-start" variant="ghost" onClick={() => openCrm(patient.path, "patient")}>{patient.name}</Button>
        </li>)}</FormyList>
      </section> : "tasks" in answer ? <section className="space-y-2" aria-label={t("tasks.title")}>
        <p role="status">{t(answer.bucket === "today" ? "taskWorkspace.today" : "taskWorkspace.overdue")} · {answer.count}</p>
        <FormyList count={answer.count}>{answer.tasks.map(task => <li key={task.id} className="py-1">
          <Link className="platforma-focus-ring break-words font-medium text-brand-700 underline underline-offset-4" to={`/app/tasks?task=${task.id}`}>{task.title}</Link>
          <p className="text-platforma-subtle">{[task.due_at && formatFormyDate(task.due_at, timeZone),
            t(`taskWorkspace.status.${task.status}`), task.assignee_name].filter(Boolean).join(" · ")}</p>
        </li>)}</FormyList>
        {answer.count > answer.tasks.length && <Link className="underline" to={`/app/tasks?tab=${answer.bucket}&assignee=${userId}&status=active`}>{t("tasks.title")}</Link>}
      </section> : <section className="space-y-2" aria-label={t(`voice.command.${answer.heading}`)}>
        <p role="status">{answer.own ? t("voice.list.own") : t(`voice.command.${answer.heading}`)} · {answer.count}</p>
        <ScheduleRows rows={answer.visits.map(visit => ({
          id: visit.id, start: clinicStamp(visit.start_at, timeZone), end: clinicStamp(visit.end_at, timeZone),
          specialist: visit.resource_name || "", service: visit.service_name || "", branch: visit.branch_name || "",
          status: visit.status, patient: visit.client && visit.client_name && hasPermission(user, status.business, "clients", "view")
            ? { id: visit.client, name: visit.client_name } : null,
        }))} total={answer.count} groupDates />
        {answer.count > answer.visits.length && answer.patient && <Link className="platforma-focus-ring underline"
          to={dental ? patientSectionPath(patientPath(`/app/clients/${answer.patient}`), "visits")
            : `/app/clients/${answer.patient}?tab=appointments`}>{t("voice.command.moreVisits")}</Link>}
      </section>;
  }

  function resetConversation() {
    floating?.cancelVoiceRequest();
    cancelAudio();
    chat.newConversation();
    setLocalExchanges([]);
    setPendingQuestion(null);
    setCommandResult(undefined);
    setHelpTopic(undefined);
    setPageGuide(undefined);
    setGuideTarget(null);
    setGuideTargetMissing(false);
    setText("");
    setUnsent(null);
    setAccessNotice(false);
    setError(null);
    textInput.current?.focus();
  }

  const showChatHeader = floating && (floating.docked || visiblePending || chat.selected || localExchanges.length > 0);
  const starters = floating?.docked && !resolvingRole && !accessNotice && !localExchanges.length && !waiting && !failed && !audioBusy && !text.trim() && !unsent && !recorded &&
    (!chat.selected || chat.history.isSuccess && chat.turns.length === 0)
    ? formyStarters(user, status, dentalBooking, currentEntity?.entity === "appointments") : [];
  const expandControl = floating && !floating.docked && <Button type="button" size="icon" variant="ghost"
    aria-label={workspaceCopy.expand} title={workspaceCopy.expand} onClick={floating.onExpand}><PanelRightOpen size={16} aria-hidden="true" /></Button>;
  function sendMessage(message: string, recording?: RecordingContext, choice?: FormyChoice) {
    if (!message || commandBusy || chat.busy || activeLocation.current !== location.key) return false;
    const spokenCommand = formyCommandText(message);
    const suggestions = !choice && /^(?:что (?:ты |вы )?уме(?:ешь|ете)|что ты можешь|чем (?:ты )?можешь помочь|какие команды (?:ты )?(?:знаешь|поддерживаешь)|не істей аласың|не істей аласыз|қандай командаларды білесің|what can you do)[.!?]*$/iu.test(spokenCommand);
    const guide = !choice && pageGuideCommand(spokenCommand);
    const match = !choice && (formyNavigation(spokenCommand, t) ?? formyCommand(spokenCommand, dentalSetup)
      ?? listFollowUp(spokenCommand, localExchanges.at(-1), chat.latest));
    // The generic day is the entire accessible calendar. "My practice" has its own scope.
    const command = match && "kind" in match && match.kind === "today" && !chat.history.isError ? undefined : match;
    const help = !choice && formyHelpTopic(spokenCommand, dentalBooking, dentalSetup);
    if (!suggestions && !command && !help && !guide && chat.history.isError) return false;

    const sentAt = new Date().toISOString();
    if (widget && !recording) textInput.current?.focus({ preventScroll: true });
    followReplies.current = true;
    if (scrollArea.current) scrollArea.current.scrollTop = scrollArea.current.scrollHeight;
    cancelAudio();
    setAccessNotice(false);
    setError(null);
    setCommandResult(undefined);
    setHelpTopic(undefined);
    setPageGuide(undefined);
    setGuideTarget(null);
    setGuideTargetMissing(false);
    if (suggestions) {
      const result = { suggestions: true } as const;
      setCommandResult({ key: location.key, result });
      rememberLocal(message, { result }, sentAt);
      setText("");
      return true;
    }
    if (guide) {
      const answer = inspectFormyPage(guide, getRouteTitle(location.pathname, t));
      setPageGuide(answer);
      rememberLocal(message, { guide: answer }, sentAt);
      setText("");
      setUnsent(null);
      if (answer.targets.length === 1 && (answer.kind === "found" || answer.kind === "errors")) {
        pointToGuideTarget(answer.targets[0].element, false);
      }
      return true;
    }
    if (command) {
      if (widget) {
        setPendingQuestion({ message, sequence: chat.latest?.sequence ?? 0, remote: false, sentAt });
        setText("");
      }
      void submitCommand(command, message, sentAt);
      return true;
    }
    if (help) {
      if (canUseLearningTopic(help, user, status.business)) {
        setHelpTopic(help);
        rememberLocal(message, { topic: help }, sentAt);
        setText("");
      } else {
        const denial = { message: "denied" } as const;
        setCommandResult({ key: location.key, result: denial });
        rememberLocal(message, { result: denial }, sentAt);
        if (widget) setText("");
      }
      return true;
    }
    if (widget) {
      if (!choice && chat.latest?.status !== "clarifying") setBookingWindowForText(!recording);
      floating?.onSend();
      setPendingQuestion({ message, sequence: chat.latest?.sequence ?? 0, remote: true, sentAt });
      setText("");
    }
    chat.send.mutate({ message, currentEntity: recording ? recording.entity : selectedContext,
      currentBranch: recording ? recording.branch : currentBranch, choice }, {
      onSuccess: sent => { if (!widget) setText(""); finishSend(sent); },
      onError: () => { if (activeLocation.current === location.key) setText(draft => draft || message); },
      onSettled: () => { if (widget) setPendingQuestion(null); },
    });
    return true;
  }

  function editQuestion(question: string) {
    cancelAudio();
    setText(question);
    requestAnimationFrame(() => textInput.current?.focus());
  }

  const editButton = (question: string) => <Button type="button" variant="ghost" size="icon" className="formy-edit-question"
    aria-label={t("voice.editRequest")} title={t("voice.editRequest")} disabled={Boolean(unsent) || chat.busy || commandBusy || audioBusy}
    onClick={() => editQuestion(question)}><Pencil size={14} aria-hidden="true" /></Button>;
  const didNotHearSpeech = speechIssue.messageKey === "voice.speechError.noSpeech";
  const speechNotice = speechError == null ? null : didNotHearSpeech
    ? <p role="status" className="px-1 py-1 text-sm text-platforma-subtle">
      <strong className="font-medium text-platforma-text">{t("voice.speechError.repeatTitle")}</strong>. {t("voice.speechError.noSpeech")}
    </p>
    : <StatusNotice tone={appErrorNoticeTone(speechIssue.error)}
      title={t("voice.speechError.title")} description={t(speechIssue.messageKey || speechIssue.error.messageKey)} />;
  const recorderNotice = recorder.error ? <p role="alert" className="text-sm text-platforma-danger">{t(`voice.error.${recorder.error}`)}</p> : null;

  return <div className={floating ? "formy-live-panel" : "flex min-w-0 flex-col gap-3 [&_button]:min-h-11"} data-testid="voice-panel-content">
    {guideTarget && <FormyGuideMarker target={guideTarget} />}
    {floating && showChatHeader && <header className="formy-chat-header">
      {floating.docked && <span className="font-semibold">{t("voice.formy")}</span>}
      <div className="formy-chat-actions">
        {(chat.selected || text || unsent || localExchanges.length > 0) && <Button type="button" size="icon" variant="ghost"
          aria-label={t("agentChat.new")} title={t("agentChat.new")} disabled={chat.busy || commandBusy}
          onClick={resetConversation}><SquarePen size={16} aria-hidden="true" /></Button>}
        {expandControl}
        <Button type="button" size="icon" variant="ghost" aria-label={workspaceCopy.minimize} title={workspaceCopy.minimize}
          onClick={floating.docked ? floating.onMinimize : floating.onClose}>
          <Minus size={18} aria-hidden="true" />
        </Button>
        {floating.docked && <>
          <Button type="button" size="icon" variant="ghost" aria-label={t("common.close")} title={t("common.close")} onClick={floating.onClose}>
            <X size={17} aria-hidden="true" />
          </Button>
        </>}
      </div>
    </header>}
    {!floating && (!workspace || !settled) && !resultShowsFailure && <p role="status" className="min-w-0 text-sm leading-6">{stateLabel}{waiting && <LoaderCircle size={16} className="ml-2 inline motion-safe:animate-spin" aria-hidden="true" />}</p>}
    <div className={widget ? "formy-chat-scroll platforma-focus-ring" : "contents"} ref={widget ? scrollArea : undefined}
      role={widget ? "region" : undefined} aria-label={widget ? t("voice.results") : undefined}
      tabIndex={widget && (chat.turns.length > 0 || localExchanges.length > 0) ? 0 : undefined} onScroll={widget ? event => {
      const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
      followReplies.current = scrollHeight - scrollTop - clientHeight < 24;
    } : undefined}>
    <div ref={widget ? replies : undefined} className={floating ? "formy-live-result min-w-0 space-y-3" : "min-w-0 flex-1 space-y-4"}>
    <FormyListContext.Provider value={{ small: Boolean(floating && !floating.docked), conversation: chat.selected }}>
    {starters.length > 0 && <ul aria-label={t("voice.starter.label")} className="space-y-1">
      {starters.map(key => <li key={key}><Button type="button" variant="ghost" size="sm"
        className="h-auto min-h-9 w-full justify-start whitespace-normal px-2 py-1.5 text-start leading-5 [@media(pointer:coarse)]:min-h-11"
        onClick={() => { setText(t(key)); textInput.current?.focus(); }}>
        {t(key)}
      </Button></li>)}
    </ul>}
    {widget && [
      ...chat.turns.map(turn => ({
        key: turn.id,
        sequence: turn.sequence,
        question: turn.redacted ? undefined : turn.message,
        sentAt: turn.created_at,
        reply: turn.id === chat.latest?.id && result
          ? result
          : <VoiceTurnResult turn={turn} timeZone={timeZone} businessId={status.business} compact readOnly busy={false} canExecute={false}
            speechConversation={speechConversation} speechVisible={widgetOpen !== false}
            onShiftSource={floating?.onClose} onAction={() => undefined} />,
      })),
      ...localExchanges.map(exchange => ({
        key: exchange.id,
        sequence: exchange.afterSequence,
        question: exchange.question,
        sentAt: exchange.sentAt,
        reply: "guide" in exchange ? renderPageGuide(exchange.guide) : "topic" in exchange ? renderHelp(exchange.topic) : renderCommand(exchange.result),
      })),
    ].sort((left, right) => left.sequence - right.sequence).map(({ key, question, reply, sentAt }) => (
      <article key={key} className="formy-chat-turn platforma-focus-ring" data-formy-activity-target={key} tabIndex={-1}>
        {question && <div className="formy-chat-question"><p className="whitespace-pre-wrap break-words">{question}</p>
          <div className="formy-question-meta">{editButton(question)}<FormyMessageTime date={sentAt} timeZone={timeZone} /></div>
        </div>}
        {reply}
      </article>
    ))}
    {widget && visiblePending && <article className="formy-chat-turn" data-pending>
      <div className="formy-chat-question"><p className="whitespace-pre-wrap break-words">{visiblePending.message}</p>
        <FormyMessageTime date={visiblePending.sentAt} timeZone={timeZone} />
      </div>
      <p role="status" className="text-sm text-platforma-subtle">{t(visiblePending.remote ? "agentChat.status.preparing" : "voice.formyThinking")}</p>
    </article>}
    {accessNotice && <div role="alert" className="space-y-1 text-sm">
      <p className="font-semibold">{t("fallback.permission.title")}</p>
      <p>{t("actions.errorForbidden")}</p>
    </div>}
    {chat.history.isLoading && <LoadingState />}
    {chat.history.error && !localAnswer && <ErrorState error={chat.history.error} action={<Button onClick={() => chat.history.refetch()}>{t("common.retry")}</Button>} />}
    {!widget && commandBusy && <p role="status">{t("voice.formyThinking")}</p>}
    {!widget && helpTopic && renderHelp(helpTopic)}
    {!widget && visibleCommandResult && renderCommand(visibleCommandResult)}
    {!widget && pageGuide && renderPageGuide(pageGuide)}
    {guideTargetMissing && <p role="status" className="text-sm text-platforma-subtle">{t("voice.pageGuide.targetGone")}</p>}
    {!widget && chat.send.isPending && <p role="status" className="text-sm text-platforma-subtle">{t("agentChat.status.preparing")}</p>}
    {!widget && chat.latest?.status === "failed" && !chat.latest.redacted && <div className="formy-chat-question">
      <p className="whitespace-pre-wrap break-words">{chat.latest.message}</p>
      <div className="formy-question-meta">{editButton(chat.latest.message)}<FormyMessageTime date={chat.latest.created_at} timeZone={timeZone} /></div>
    </div>}
    {!widget && (!workspace || !settled) && (settled ? <details key={chat.latest!.id}><summary className="platforma-focus-ring cursor-pointer py-3 text-sm underline underline-offset-4">{t("voice.details")}</summary>
      <div className="pt-2">{result}</div></details> : result)}
    {!floating && speechNotice}
    {(error || (!localAnswer && (chat.send.error || chat.action.error))) && <ErrorState error={error || chat.send.error || chat.action.error} />}
    {!floating && recorderNotice}
    {!floating && !voiceReady && <p role="status" className="text-sm text-platforma-subtle">{t("voice.unavailable")}</p>}
    {unsent && !chat.busy && <Button onClick={() => { setError(null); void submit(unsent).catch(setError); }}>{t("common.retry")}</Button>}
    {contextLabel && <Button type="button" size="sm" variant={includeContext ? "secondary" : "ghost"}
      className="h-auto min-h-9 max-w-full justify-start whitespace-normal text-start [@media(pointer:coarse)]:min-h-11"
      aria-pressed={includeContext} disabled={chat.busy || audioBusy || Boolean(recorded || unsent)}
      onClick={() => setConsentedContext(includeContext ? "" : contextKey)}>
      {includeContext ? <Check size={16} aria-hidden="true" /> : <Link2 size={16} aria-hidden="true" />}
      {contextLabel}
    </Button>}
    {(liveActive || live.connecting || liveFailed) && <section className="space-y-3" aria-label={t("voice.transcript")}>
      <p className="text-sm font-medium">{t(liveFailed ? "voice.liveInterrupted" : transcribing ? "voice.transcribing" : live.connecting ? "voice.liveConnecting" : "voice.listening")}</p>
      <p data-testid="voice-live-transcript" aria-live="polite" aria-atomic="true" className="min-h-28 whitespace-pre-wrap break-words text-lg leading-8 text-platforma-text">{live.partial || t("voice.speakNow")}</p>
      {!liveFailed && <p className="text-sm text-platforma-subtle">{t("voice.partialTranscript")}</p>}
      {liveFailed && live.partial && editButton(live.partial)}
    </section>}

    </FormyListContext.Provider>
    </div>
    </div>
    <div className={floating ? "formy-live-controls" : "space-y-2 bg-surface-card"}>
    {floating && (speechNotice || recorderNotice) && <div className="formy-voice-notice" data-testid="formy-voice-notice">{speechNotice}{recorderNotice}</div>}
    {floating?.showMicrophone && !voiceRequested && voiceStartNotice && <p role="status" className="formy-voice-notice text-sm text-platforma-subtle">{t(`voice.${voiceStartNotice}`)}</p>}
    {!audioBusy && !voiceRequested && (!floating || !recorded) && <form id={composerId} className={floating ? "formy-live-composer" : "rounded-control border border-platforma-control focus-within:border-brand-500"} onSubmit={event => {
      event.preventDefault();
      sendMessage(text.trim());
    }}>
      {floating ? <textarea ref={textInput} aria-label={t("voice.transcript")} placeholder={t("voice.transcript")} rows={1}
        value={text} maxLength={4000} readOnly={chat.busy || commandBusy} onChange={event => setText(event.target.value)}
        onKeyDown={event => {
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          if (canSendText && !event.repeat) event.currentTarget.form?.requestSubmit();
        }} /> : <Textarea ref={textInput} aria-label={t("voice.transcript")} placeholder={t("voice.transcript")} rows={2} className="block h-24 min-h-0 resize-none overflow-y-auto overscroll-contain border-0 bg-transparent text-base leading-6 shadow-none [scrollbar-width:thin]" value={text} maxLength={4000} disabled={chat.busy} onChange={event => setText(event.target.value)} />}
      {floating?.showMicrophone && <Button type="button" size="icon" variant="ghost" aria-label={t(text ? "voice.recordAgain" : "voice.record")}
        title={t(text ? "voice.recordAgain" : "voice.record")} disabled={voiceBlocked || chat.history.isError && !historyLoading}
        onClick={floating.requestVoice}><Mic size={18} aria-hidden="true" /></Button>}
      {floating && <Button type="submit" size="icon" className="formy-send" aria-label={t("agentChat.send")} title={t("agentChat.send")}
        disabled={!canSendText} aria-busy={commandBusy || chat.send.isPending}>
        {chat.send.isPending ? <LoaderCircle size={18} className="motion-safe:animate-spin" aria-hidden="true" /> : <ArrowUp size={18} aria-hidden="true" />}
      </Button>}
      {!showChatHeader && expandControl}
      {!floating && !recorded && <div className="flex flex-wrap items-center justify-between gap-1 px-2 pb-2">
        <div className="flex items-center gap-1">
          {!workspace && <Link className="platforma-focus-ring inline-flex size-11 items-center justify-center rounded-control text-platforma-subtle hover:text-platforma-text"
            aria-label={workspaceCopy.open} title={workspaceCopy.open}
            to={formyWorkspacePath(chat.selected)}><History size={19} aria-hidden="true" /></Link>}
          {!workspace && (chat.selected || text || unsent) && <Button type="button" size="icon" variant="ghost" className="min-w-11"
            aria-label={t("agentChat.new")} title={t("agentChat.new")} disabled={chat.busy}
            onClick={() => { cancelAudio(); chat.newConversation(); setLocalExchanges([]); setCommandResult(undefined); setHelpTopic(undefined); setText(""); setUnsent(null); setError(null); textInput.current?.focus(); }}><SquarePen size={18} aria-hidden="true" /></Button>}
        </div>
        <div className="ml-auto flex items-center gap-1">
          <Button type="button" size="icon" variant="ghost" className="min-w-11"
            aria-label={t(text ? "voice.recordAgain" : "voice.record")} title={t(text ? "voice.recordAgain" : "voice.record")}
            disabled={(!status.ready && !status.realtime_ready) || chat.busy || Boolean(unsent) || chat.history.isError}
            onClick={() => { void startRecording(); }}><Mic size={20} aria-hidden="true" /></Button>
          <Button type="submit" size="icon" className="min-w-11" aria-label={t("agentChat.send")} title={t("agentChat.send")}
            disabled={!canSendText} aria-busy={commandBusy || chat.send.isPending}>
            {chat.send.isPending ? <LoaderCircle size={20} className="motion-safe:animate-spin" aria-hidden="true" /> : <ArrowUp size={20} aria-hidden="true" />}
          </Button>
        </div>
      </div>}
    </form>}
    {floating && showAudioControls && <div className="formy-live-composer">
      <Button ref={audioCancel} size="icon" variant="ghost" aria-label={t("voice.discardRecording")}
        onClick={() => { floating.cancelVoiceRequest(); cancelAudio(); }}><X size={18} aria-hidden="true" /></Button>
      {recorder.state === "recording" ? <VoiceWaveform compact values={recorder.waveform} level={recorder.level} seconds={recorder.seconds} />
        : <span className="min-w-0 flex-1 text-sm" role="status">{t(voiceRequested ? (floating.checkingSpeech ? "voice.checkingAvailability" : "common.loading")
          : recorded && !transcribing ? "voice.recorded" : transcribing ? "voice.transcribing" : "voice.requesting")}</span>}
      {(recorder.state === "recording" || recorded && !transcribing) && <Button size="icon"
        disabled={speechError != null && (!speechIssue.retryable || speechRetryDelay > 0)}
        aria-label={t(speechError ? "common.retry" : "voice.stop")} onClick={() => { void stop(); }}><Square size={16} aria-hidden="true" /></Button>}
    </div>}
    {!floating && (audioBusy || recorded) && <div className="space-y-3">
        {recorder.state === "recording" ? <VoiceWaveform values={recorder.waveform} level={recorder.level} seconds={recorder.seconds} />
          : <p role="status" className="py-4 text-center text-sm text-platforma-subtle">{t(recorded && !transcribing ? "voice.recorded" : transcribing ? "voice.transcribing" : "voice.requesting")}</p>}
        <div className="flex items-center justify-between gap-3">
          <Button ref={audioCancel} variant="ghost" onClick={cancelAudio}>{t("voice.discardRecording")}</Button>
          {(recorder.state === "recording" || recorded && !transcribing) && <Button
            disabled={speechError != null && (!speechIssue.retryable || speechRetryDelay > 0)}
            aria-label={t(speechError ? "common.retry" : "voice.stop")} onClick={() => { void stop(); }}>
            <Square size={16} aria-hidden="true" />{speechRetryDelay > 0 ? t("fallback.retryAfter", { seconds: speechRetryDelay }) : t(speechError ? "common.retry" : "voice.stop")}</Button>}
        </div>
    </div>}
    {!floating && !status.realtime_ready && status.ready && recorder.state === "recording" && <p className="text-sm text-platforma-subtle">{t("voice.batchTranscription")}</p>}

    </div>
  </div>;
}
