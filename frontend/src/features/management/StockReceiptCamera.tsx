import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/Button";
import { useI18n } from "../../lib/i18n";

type CameraState = "idle" | "starting" | "live" | "saving" | "unavailable";

function stopStream(stream: MediaStream | undefined) {
  stream?.getTracks().forEach(track => track.stop());
}

export function StockReceiptCamera({ onPhoto }: { onPhoto: (photo: File) => void }) {
  const { t } = useI18n();
  const [state, setState] = useState<CameraState>("idle");
  const [frameReady, setFrameReady] = useState(false);
  const stream = useRef<MediaStream | undefined>(undefined);
  const video = useRef<HTMLVideoElement>(null);
  const request = useRef(0);

  function stopCamera() {
    request.current += 1;
    stopStream(stream.current);
    stream.current = undefined;
  }

  useEffect(() => () => {
    request.current += 1;
    stopStream(stream.current);
    stream.current = undefined;
  }, []);

  const showingVideo = state === "live" || state === "saving";
  useEffect(() => {
    const preview = video.current;
    if (!showingVideo || !preview) return;
    preview.srcObject = stream.current ?? null;
    return () => { preview.srcObject = null; };
  }, [showingVideo]);

  async function startCamera() {
    const version = ++request.current;
    setFrameReady(false);
    setState("starting");
    try {
      const next = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } }, audio: false,
      });
      if (version !== request.current) {
        stopStream(next);
        return;
      }
      stream.current = next;
      next.getVideoTracks().forEach(track => track.addEventListener("ended", () => {
        if (version !== request.current) return;
        stopCamera();
        setState("unavailable");
      }, { once: true }));
      setState("live");
    } catch {
      if (version === request.current) setState("unavailable");
    }
  }

  function takePhoto() {
    const preview = video.current;
    if (!preview?.videoWidth || !preview.videoHeight) return;
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 1600 / Math.max(preview.videoWidth, preview.videoHeight));
    canvas.width = Math.max(1, Math.round(preview.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(preview.videoHeight * scale));
    const version = request.current;
    try {
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Camera preview cannot be captured.");
      context.drawImage(preview, 0, 0, canvas.width, canvas.height);
      setState("saving");
      canvas.toBlob(blob => {
        if (version !== request.current) return;
        stopCamera();
        if (!blob) {
          setState("unavailable");
          return;
        }
        onPhoto(new File([blob], `receipt-photo-${Date.now()}.jpg`, { type: "image/jpeg" }));
        setState("idle");
      }, "image/jpeg", 0.88);
    } catch {
      stopCamera();
      setState("unavailable");
    }
  }

  return <div className="space-y-2">
    {(state === "idle" || state === "unavailable") && <Button type="button" variant="secondary" onClick={() => void startCamera()}>
      {t("stock.receiptCamera.open")}
    </Button>}
    {state === "starting" && <p role="status" className="text-sm text-platforma-subtle">{t("stock.receiptCamera.starting")}</p>}
    {state === "unavailable" && <p role="status" className="text-sm text-platforma-subtle">{t("stock.receiptCamera.unavailable")}</p>}
    {showingVideo && <video ref={video} muted autoPlay playsInline aria-label={t("stock.receiptCamera.preview")}
      className="max-h-56 w-full rounded-control bg-surface-muted object-contain"
      onLoadedData={() => setFrameReady(true)} />}
    {(state === "starting" || showingVideo) && <div className="flex flex-wrap gap-2">
      {showingVideo && <Button type="button" variant="secondary" onClick={takePhoto} disabled={!frameReady || state === "saving"}>
        {t("stock.receiptCamera.capture")}
      </Button>}
      <Button type="button" variant="ghost" onClick={() => { stopCamera(); setState("idle"); }}>
        {t("stock.receiptCamera.close")}
      </Button>
    </div>}
  </div>;
}
