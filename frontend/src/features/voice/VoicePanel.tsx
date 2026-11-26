import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { Mic, ArrowUp, RotateCcw, LoaderCircle, Square } from "lucide-react";
import { speechApi, type SpeechStatus } from "../../api/speech";
import { Button } from "../../components/ui/Button";
import { Textarea } from "../../components/ui/Textarea";
import { ErrorState, InlineFallback, LoadingState } from "../../components/ui/StateViews";
import { useRecoveryDelay } from "../../components/actions/useRecoveryDelay";
import { useI18n } from "../../lib/i18n";
import { hasPermission } from "../../lib/permissions";
import { useAuth } from "../auth/AuthProvider";
import { VoiceWaveform } from "./VoiceWaveform";
import { VoiceTurnResult } from "./VoiceTurnResult";
import { useVoiceRecorder } from "./useVoiceRecorder";
import { useVoicePreferences } from "./useVoicePreferences";
import { useVoiceConversation } from "./useVoiceConversation";
import type { Id } from "../../types";
import { voiceCardContext } from "./context";
import { speechFailure } from "./speechFailure";
import { useLiveSpeech } from "./useLiveSpeech";
import { FormyAvatar, type FormyState } from "./FormyAvatar";

export function VoicePanel({ userId, status, currentEntity, currentBranch, initialConversation }: { userId: Id; status: SpeechStatus; currentEntity?: ReturnType<typeof voiceCardContext>; currentBranch?: number; initialConversation?: string }) {
  const { t } = useI18n(); const { user } = useAuth();
  const { preferences } = useVoicePreferences(userId);
  const recorder = useVoiceRecorder();
  const live = useLiveSpeech(status.business);
  const [liveActive, setLiveActive] = useState(false);
  const [liveFailed, setLiveFailed] = useState(false);
  const chat = useVoiceConversation(userId, status.business, initialConversation);
  const composerId = useId();
  const [recorded, setRecorded] = useState<Blob | null>(null);
  const [unsent, setUnsent] = useState<string | null>(null);
  const [text, setText] = useState(""); const [transcribing, setTranscribing] = useState(false);
  const [error, setError] = useState<unknown>(null); const [includeContext, setIncludeContext] = useState(false);
  const [speechError, setSpeechError] = useState<unknown>(null);
  const speechIssue = useMemo(() => speechFailure(speechError), [speechError]);
  const speechRetryDelay = useRecoveryDelay(speechIssue.error);
  const abort = useRef<AbortController | null>(null); const textInput = useRef<HTMLTextAreaElement>(null);
  const audioCancel = useRef<HTMLButtonElement>(null);
  const hadAudioControls = useRef(false);
  const stopping = useRef(false);
  const starting = useRef(false);
  const focusTranscript = useRef(false);
  useEffect(() => () => { abort.current?.abort(); }, []);
  useEffect(() => { if (!transcribing && focusTranscript.current) { focusTranscript.current = false; textInput.current?.focus(); } }, [transcribing]);
  function cancelAudio() { live.cancel(); setLiveActive(false); setLiveFailed(false); recorder.cancel(); abort.current?.abort(); abort.current = null; stopping.current = false; setTranscribing(false); setRecorded(null); setSpeechError(null); }
  async function startRecording() {
    if (starting.current) return;
    starting.current = true;
    try {
      setError(null); setSpeechError(null); setLiveFailed(false);
      if (!status.realtime_ready) { await recorder.start(preferences.device); return; }
      const stream = await live.start(preferences.language, cause => {
        recorder.cancel(); setLiveActive(false); setTranscribing(false); setSpeechError(cause); setLiveFailed(true);
      });
      if (!stream) return;
      setLiveActive(true);
      const started = await recorder.start(preferences.device, false, stream.send);
      if (!started) { live.cancel(); setLiveActive(false); }
    } finally { starting.current = false; }
  }
  async function submit(message: string) {
    setUnsent(message);
    await chat.send.mutateAsync({ message, currentEntity: includeContext ? currentEntity : undefined, currentBranch });
    setUnsent(null); setText("");
  }
  async function stop(send = true) {
    if (stopping.current) return;
    stopping.current = true;
    const controller = new AbortController(); abort.current = controller;
    setTranscribing(send); setError(null); setSpeechError(null);
    let recognizing = true;
    try {
      const audio = recorded || await recorder.stop();
      if (!audio || controller.signal.aborted) return;
      if (liveActive && live.session.current) {
        setTranscribing(true);
        const transcript = await live.session.current.finish();
        if (controller.signal.aborted) return;
        setText(transcript); setLiveActive(false); focusTranscript.current = true;
        return;
      }
      setRecorded(audio);
      if (!send) return;
      const result = await speechApi.transcribe(status.business, audio, preferences.language, controller.signal,
        includeContext ? currentEntity : undefined);
      if (controller.signal.aborted) return;
      recognizing = false;
      setRecorded(null); setTranscribing(false);
      setText(result.text); focusTranscript.current = true;
    } catch (cause) { if (!controller.signal.aborted) { if (recognizing) setSpeechError(cause); else setError(cause); } }
    finally { if (abort.current === controller) { stopping.current = false; abort.current = null; if (!controller.signal.aborted) setTranscribing(false); } }
  }
  recorder.limitCallback.current = () => { void stop(liveActive); };
  useEffect(() => { if (recorder.error && liveActive) { live.cancel(); setLiveActive(false); setLiveFailed(true); } }, [recorder.error, liveActive]);
  const audioBusy = recorder.state !== "idle" || transcribing || live.connecting;
  useEffect(() => {
    const hasAudioControls = audioBusy || Boolean(recorded);
    if ((hasAudioControls || hadAudioControls.current) && document.activeElement === document.body) {
      (hasAudioControls ? audioCancel.current : textInput.current)?.focus({ preventScroll: true });
    }
    hadAudioControls.current = hasAudioControls;
  }, [audioBusy, recorded, recorder.state, transcribing]);
  const canExecute = hasPermission(user, status.business, "ai_pipeline", "approve") && hasPermission(user, status.business, "ai_pipeline", "execute");
  const showResult = !audioBusy && !recorded && !chat.send.isPending && chat.latest && !chat.history.isError;
  const waiting = transcribing || live.connecting || recorder.state === "requesting" || chat.busy || chat.history.isLoading;
  const failed = Boolean(error || speechError || recorder.error || chat.send.error || chat.action.error || chat.history.error || chat.latest?.status === "failed");
  const avatarState: FormyState = recorder.state === "recording" ? "listening" : waiting ? "thinking"
    : !failed && showResult && ["completed", "clarifying", "awaiting_confirmation"].includes(chat.latest!.status) ? "replying" : "idle";
  const settled = showResult && ["completed", "cancelled"].includes(chat.latest!.status);
  const discarded = chat.latest?.status === "cancelled" && chat.latest.actions.length > 0 && chat.latest.actions.every(action => action.status === "rejected");
  const firstLine = chat.latest?.response.split("\n")[0] || "";
  const summary = settled ? chat.latest!.status === "cancelled" ? t(discarded ? "voice.proposalDiscarded" : "agentChat.status.cancelled")
    : chat.latest!.actions.length ? t("voice.completed") : `${firstLine.slice(0, 240)}${firstLine.length > 240 ? "…" : ""}` : "";
  const result = showResult && <VoiceTurnResult turn={chat.latest!} busy={chat.action.isPending} canExecute={canExecute}
    onAction={kind => chat.action.mutate({ kind, turn: chat.latest! })} />;
  const stateLabel = recorder.state === "recording" ? t("voice.listening") : transcribing ? t("voice.transcribing")
    : live.connecting || recorder.state === "requesting" ? t("voice.requesting") : waiting ? t("voice.formyThinking")
      : failed ? t("voice.formyError") : summary || (showResult ? t("voice.review") : t("voice.formyReady"));
  return <div className="flex min-w-0 flex-col gap-3 [&_button]:min-h-11" data-testid="voice-panel-content">
    <div className="flex items-center gap-3"><FormyAvatar key={`${chat.latest?.id ?? "empty"}:${chat.latest?.status}:${avatarState}`} state={avatarState} /><p role="status" className="min-w-0 text-sm leading-6">{stateLabel}{waiting && <LoaderCircle size={16} className="ml-2 inline motion-safe:animate-spin" aria-hidden="true" />}</p></div>
    <div className="min-w-0 flex-1 space-y-4">
    {chat.history.isLoading && <LoadingState />}
    {chat.history.error && <ErrorState error={chat.history.error} action={<Button onClick={() => chat.history.refetch()}>{t("common.retry")}</Button>} />}
    {chat.send.isPending && <p role="status" className="text-sm text-platforma-subtle">{t("agentChat.status.preparing")}</p>}
    {settled ? <details key={chat.latest!.id}><summary className="platforma-focus-ring cursor-pointer py-3 text-sm underline underline-offset-4">{t("voice.details")}</summary>
      <div className="pt-2">{result}</div></details> : result}
    {showResult && ["awaiting_confirmation", "clarifying"].includes(chat.latest!.status) && <Button variant="secondary" disabled={chat.busy}
      onClick={() => { setText(chat.latest!.message); focusTranscript.current = true; requestAnimationFrame(() => textInput.current?.focus()); }}>{t("voice.editRequest")}</Button>}
    {speechError != null && <InlineFallback error={speechIssue.error}
      title={speechIssue.messageKey ? t("voice.speechError.title") : undefined}
      message={speechIssue.messageKey ? t(speechIssue.messageKey) : undefined} />}
    {(error || chat.send.error || chat.action.error) && <ErrorState error={error || chat.send.error || chat.action.error} />}
    {recorder.error && <p role="alert" className="text-sm text-platforma-danger">{t(`voice.error.${recorder.error}`)}</p>}
    {!status.ready && !status.realtime_ready && <p role="status" className="text-sm text-platforma-subtle">{t("voice.unavailable")}</p>}
    {unsent && !chat.busy && <Button onClick={() => { setError(null); void submit(unsent).catch(setError); }}>{t("common.retry")}</Button>}
    {currentEntity && !audioBusy && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={includeContext} disabled={chat.busy || Boolean(unsent)}
      onChange={event => setIncludeContext(event.target.checked)} />{t("voice.context", { entity: t(`aiWorkflow.source.${currentEntity.entity}`), id: currentEntity.id })}</label>}
    {(liveActive || live.connecting || liveFailed) && <section className="space-y-3" aria-label={t("voice.transcript")}>
      <p className="text-sm font-medium">{t(liveFailed ? "voice.liveInterrupted" : transcribing ? "voice.transcribing" : live.connecting ? "voice.liveConnecting" : "voice.listening")}</p>
      <p data-testid="voice-live-transcript" aria-live="polite" aria-atomic="true" className="min-h-28 whitespace-pre-wrap break-words text-lg leading-8 text-platforma-text">{live.partial || t("voice.speakNow")}</p>
      {!liveFailed && <p className="text-sm text-platforma-subtle">{t("voice.partialTranscript")}</p>}
      {liveFailed && live.partial && <Button variant="secondary" onClick={() => {
        setText(live.partial); setLiveFailed(false); focusTranscript.current = true;
        requestAnimationFrame(() => textInput.current?.focus());
      }}>{t("voice.editRequest")}</Button>}
    </section>}

    </div>
    <div className="space-y-2 border-t border-platforma-border bg-surface-card pt-3">
    {!audioBusy && <form id={composerId} className="space-y-2" onSubmit={event => {
      event.preventDefault();
      if (!text.trim() || chat.busy || chat.history.isError) return;
      cancelAudio();
      setError(null);
      chat.send.mutate({ message: text.trim(), currentEntity: includeContext ? currentEntity : undefined, currentBranch }, {
        onSuccess: () => { setText(""); },
      });
    }}>
      <Textarea ref={textInput} aria-label={t("voice.transcript")} placeholder={t("voice.transcript")} rows={2} className="min-h-20 max-h-40 text-base leading-6" value={text} maxLength={4000} disabled={chat.busy} onChange={event => setText(event.target.value)} />

    </form>}
    <div className={audioBusy || recorded ? "space-y-3" : "flex items-center gap-2"}>
      {audioBusy || recorded ? <>
        {recorder.state === "recording" ? <VoiceWaveform values={recorder.waveform} level={recorder.level} seconds={recorder.seconds} />
          : <p role="status" className="py-4 text-center text-sm text-platforma-subtle">{t(recorded && !transcribing ? "voice.recorded" : transcribing ? "voice.transcribing" : "voice.requesting")}</p>}
        <div className="flex items-center justify-between gap-3">
          <Button ref={audioCancel} variant="ghost" onClick={cancelAudio}>{t("voice.discardRecording")}</Button>
          {(recorder.state === "recording" || recorded && !transcribing) && <Button
            disabled={speechError != null && (!speechIssue.retryable || speechRetryDelay > 0)}
            aria-label={t(speechError ? "common.retry" : "voice.stop")} onClick={() => { void stop(); }}>
            <Square size={16} aria-hidden="true" />{speechRetryDelay > 0 ? t("fallback.retryAfter", { seconds: speechRetryDelay }) : t(speechError ? "common.retry" : "voice.stop")}</Button>}
        </div>
      </> : <>
        <Button variant="secondary" className="min-h-11 flex-1" disabled={(!status.ready && !status.realtime_ready) || chat.busy || Boolean(unsent) || chat.history.isError}
          onClick={() => { void startRecording(); }}><Mic size={20} aria-hidden="true" />{t(text ? "voice.recordAgain" : "voice.record")}</Button>
        <Button type="submit" form={composerId} size="icon" aria-label={t("agentChat.send")} disabled={!text.trim() || chat.busy || chat.history.isError}
        aria-busy={chat.send.isPending}>{chat.send.isPending ? <LoaderCircle size={20} className="motion-safe:animate-spin" aria-hidden="true" /> : <ArrowUp size={20} aria-hidden="true" />}</Button>
        {(chat.selected || text || unsent) && <Button size="icon" variant="ghost" aria-label={t("agentChat.new")} disabled={chat.busy}
          onClick={() => { cancelAudio(); chat.newConversation(); setText(""); setUnsent(null); setError(null); }}><RotateCcw size={18} aria-hidden="true" /></Button>}
      </>}
    </div>
    {!status.realtime_ready && status.ready && recorder.state === "recording" && <p className="text-sm text-platforma-subtle">{t("voice.batchTranscription")}</p>}

    {!audioBusy && !recorded && <Link className="platforma-focus-ring inline-flex min-h-10 items-center text-sm text-platforma-subtle underline underline-offset-4"
      to={`/app/voice/history${chat.selected ? `?conversation=${encodeURIComponent(chat.selected)}` : ""}`}>{t("voice.history")}</Link>}
    </div>
  </div>;
}
