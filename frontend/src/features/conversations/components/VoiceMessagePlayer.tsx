import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Download, LoaderCircle, Mic, Pause, Play } from "lucide-react";

import { fileAttachmentsApi } from "../../../api/fileAttachments";
import { Button } from "../../../components/ui/Button";
import { cn } from "../../../lib/cn";
import type { FileAttachment } from "../../../types";
import type { Translate } from "../conversationTypes";
import { downloadInboundMedia } from "./InboundMediaFile";

const speeds = [1, 1.5, 2];
let playingVoice: HTMLAudioElement | null = null;

async function readWaveform(blob: Blob) {
  const context = new OfflineAudioContext(1, 1, 12_000);
  const buffer = await context.decodeAudioData(await blob.arrayBuffer());
  const samples = buffer.getChannelData(0);
  const segments = Math.min(44, samples.length);
  const peaks = Array.from({ length: segments }, (_, index) => {
    const start = Math.floor(index * samples.length / segments);
    const end = Math.floor((index + 1) * samples.length / segments);
    const stride = Math.max(1, Math.floor((end - start) / 512));
    let peak = 0;
    for (let frame = start; frame < end; frame += stride) {
      peak = Math.max(peak, Math.abs(samples[frame]));
    }
    return peak;
  });
  const maxPeak = Math.max(0.01, ...peaks);
  return peaks.map(peak => 10 + 90 * peak / maxPeak);
}

function formatPosition(seconds: number) {
  const total = Math.floor(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function playAudio(audio: HTMLAudioElement, onError: () => void) {
  void audio.play().catch((error: unknown) => {
    if (!(error instanceof DOMException && error.name === "AbortError")) onError();
  });
}

export function VoiceMessagePlayer({ attachment, t }: { attachment: FileAttachment; t: Translate }) {
  const card = useRef<HTMLDivElement>(null);
  const player = useRef<HTMLAudioElement>(null);
  const playRequested = useRef(false);
  const requestInFlight = useRef(false);
  const [playing, setPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [position, setPosition] = useState(0);
  const [speedIndex, setSpeedIndex] = useState(0);
  const [waveform, setWaveform] = useState<number[]>([]);
  const [playFailed, setPlayFailed] = useState(false);
  const { mutate: fetchAudio, data: blob, isIdle, isPending, isError } = useMutation({
    mutationFn: () => fileAttachmentsApi.downloadBlob(attachment.id),
    gcTime: 0,
    onError: () => { playRequested.current = false; },
    onSettled: () => { requestInFlight.current = false; },
  });
  const prepareAudio = useCallback(() => {
    if (requestInFlight.current) return;
    requestInFlight.current = true;
    fetchAudio();
  }, [fetchAudio]);

  useEffect(() => {
    if (!isIdle || !card.current) return;
    if (typeof IntersectionObserver === "undefined") {
      prepareAudio();
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      prepareAudio();
    });
    observer.observe(card.current);
    return () => observer.disconnect();
  }, [isIdle, prepareAudio]);

  useEffect(() => {
    const audio = player.current;
    if (!audio || !blob) return;
    let active = true;
    const url = URL.createObjectURL(blob);
    audio.src = url;
    if (playRequested.current) {
      playRequested.current = false;
      playAudio(audio, () => { if (active) setPlayFailed(true); });
    }
    void readWaveform(blob).then(peaks => {
      if (active) setWaveform(peaks);
    }).catch(() => {
      // Browsers may play formats they cannot decode for waveform visualization.
    });
    return () => {
      active = false;
      if (playingVoice === audio) playingVoice = null;
      audio.pause();
      audio.removeAttribute("src");
      URL.revokeObjectURL(url);
    };
  }, [blob]);

  function togglePlayback() {
    const audio = player.current;
    if (!audio) return;
    setPlayFailed(false);
    if (requestInFlight.current || (blob && !audio.hasAttribute("src"))) {
      playRequested.current = true;
    } else if (!blob || audio.error) {
      playRequested.current = true;
      setWaveform([]);
      setPosition(0);
      setDuration(0);
      prepareAudio();
    } else if (audio.paused) {
      playAudio(audio, () => setPlayFailed(true));
    } else {
      audio.pause();
    }
  }

  const progress = duration ? Math.min(1, position / duration) : 0;
  const playbackLabel = playing ? t("conversations.media.pause") : t("conversations.media.listen");
  const PlaybackIcon = isPending ? LoaderCircle : playing ? Pause : Play;

  return <div ref={card}>
    <audio ref={player} preload="metadata"
      onDurationChange={event => {
        const length = event.currentTarget.duration;
        setDuration(Number.isFinite(length) ? length : 0);
      }}
      onTimeUpdate={event => setPosition(event.currentTarget.currentTime)}
      onPlay={event => {
        if (playingVoice !== event.currentTarget) playingVoice?.pause();
        playingVoice = event.currentTarget;
        setPlaying(true);
      }}
      onPause={event => {
        if (playingVoice === event.currentTarget) playingVoice = null;
        setPlaying(false);
      }}
      onEnded={() => setPlaying(false)}
      onError={() => setPlayFailed(true)} />
    <div className="flex items-center gap-2.5">
      <Button type="button" variant="secondary" size="icon" className="shrink-0 rounded-full text-brand-700"
        aria-label={playbackLabel} title={playbackLabel} aria-busy={isPending}
        onClick={togglePlayback}>
        <PlaybackIcon size={17} className={isPending ? "motion-safe:animate-spin" : undefined} aria-hidden="true" />
      </Button>
      <div className="min-w-0 flex-1">
        <div className="platforma-focus-ring relative flex h-7 items-center rounded-sm focus-within:ring-2 focus-within:ring-brand-600">
          {waveform.length ? <div className="flex h-6 w-full items-center gap-px" aria-hidden="true" data-voice-waveform>
            {waveform.map((peak, index) => <span key={index}
              className={cn("min-w-0 flex-1 rounded-full", (index + 1) / waveform.length <= progress ? "bg-brand-700" : "bg-platforma-control")}
              style={{ height: `${peak}%` }} />)}
          </div> : <div className="h-0.5 w-full rounded-full bg-platforma-border" aria-hidden="true">
            <div className="h-full rounded-full bg-brand-700" style={{ width: `${progress * 100}%` }} />
          </div>}
          {duration > 0 && <span aria-hidden="true" className="pointer-events-none absolute size-2.5 -translate-x-1/2 rounded-full bg-brand-700 ring-2 ring-surface-card"
            style={{ left: `${progress * 100}%` }} />}
          {duration > 0 && <input type="range" min={0} max={duration} step={0.01} value={position}
            aria-label={t("conversations.media.position")}
            aria-valuetext={`${formatPosition(position)} / ${formatPosition(duration)}`}
            className="absolute inset-0 m-0 w-full cursor-pointer opacity-0"
            onChange={event => {
              if (!player.current) return;
              const seconds = Number(event.currentTarget.value);
              player.current.currentTime = seconds;
              setPosition(seconds);
            }} />}
        </div>
        <div className="text-xs leading-none tabular-nums text-platforma-subtle">
          {duration > 0 ? `${formatPosition(position)} / ${formatPosition(duration)}` : t("conversations.media.kind.audio")}
        </div>
      </div>
      {duration > 0 ? <Button type="button" variant="ghost" size="icon" className="h-9 w-10 shrink-0 text-xs tabular-nums"
        aria-label={t("conversations.media.speed", { speed: speeds[speedIndex] })} onClick={() => {
          const next = (speedIndex + 1) % speeds.length;
          if (player.current) player.current.playbackRate = speeds[next];
          setSpeedIndex(next);
        }}>{speeds[speedIndex]}×</Button>
        : <Mic size={17} className="mx-2.5 shrink-0 text-platforma-subtle" aria-hidden="true" />}
    </div>
    {(isError || playFailed) && <p role="alert" className="mt-2 text-xs text-platforma-danger">{t("conversations.media.openFailed")}</p>}
  </div>;
}

export function VoiceMessageDownload({ attachment, t }: { attachment: FileAttachment; t: Translate }) {
  const action = useMutation({ mutationFn: () => downloadInboundMedia(attachment) });
  const label = t("conversations.media.download");
  const Icon = action.isPending ? LoaderCircle : Download;
  return <>
    <Button type="button" variant="ghost" size="icon" className="h-8 w-8 shrink-0"
      aria-label={label} title={label} aria-disabled={action.isPending} aria-busy={action.isPending}
      onClick={() => { if (!action.isPending) action.mutate(); }}>
      <Icon size={15} className={action.isPending ? "motion-safe:animate-spin" : undefined} aria-hidden="true" />
    </Button>
    {action.isError && <span role="alert" className="w-full text-right text-platforma-danger">{t("conversations.media.openFailed")}</span>}
  </>;
}
