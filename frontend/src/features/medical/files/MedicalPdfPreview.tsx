import { ChevronLeft, ChevronRight, Minus, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { AnnotationMode, getDocument, GlobalWorkerOptions, type PDFDocumentProxy, type RenderTask } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { Button } from "../../../components/ui/Button";
import { Select } from "../../../components/ui/Select";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { useI18n } from "../../../lib/i18n";

GlobalWorkerOptions.workerSrc = workerUrl;
const assets = import.meta.glob<string>("/node_modules/pdfjs-dist/{cmaps,standard_fonts,wasm}/*", { eager: true, query: "?url", import: "default" });
class LocalPdfAssets {
  async fetch({ kind, filename }: { kind: string; filename: string }) {
    const folder = { cMapUrl: "cmaps", standardFontDataUrl: "standard_fonts", wasmUrl: "wasm" }[kind];
    const url = folder && assets[`/node_modules/pdfjs-dist/${folder}/${filename}`];
    if (!url) throw new Error("PDF asset unavailable");
    const response = await fetch(url, { credentials: "omit" });
    if (!response.ok) throw new Error("PDF asset unavailable");
    return new Uint8Array(await response.arrayBuffer());
  }
}

export function loadMedicalPdf(data: Uint8Array) {
  return getDocument({ data, BinaryDataFactory: LocalPdfAssets,
    useWorkerFetch: false, enableXfa: false, stopAtErrors: true, verbosity: 0 });
}

const readerZoom = [1, 1.25, 1.5, 2, 3];

export default function MedicalPdfPreview({ blob, name, onRetry, reader = false }: {
  blob: Blob; name: string; onRetry: () => void; reader?: boolean;
}) {
  const { t } = useI18n();
  const [document, setDocument] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [{ width, height }, setSize] = useState({ width: 0, height: 0 });
  const [rendering, setRendering] = useState(true);
  const [error, setError] = useState(false);
  const [text, setText] = useState("");
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!host.current) return;
    const observer = new ResizeObserver(([entry]) => {
      const width = Math.floor(entry.contentRect.width);
      const height = reader ? Math.floor(entry.contentRect.height) : 0;
      setSize(current => current.width === width && current.height === height ? current : { width, height });
    });
    observer.observe(host.current); return () => observer.disconnect();
  }, [reader]);
  useEffect(() => {
    let active = true;
    let task: ReturnType<typeof getDocument> | undefined;
    setDocument(null); setPage(1); setText(""); setError(false); setRendering(true);
    void blob.arrayBuffer().then(data => {
      if (!active) return;
      task = loadMedicalPdf(new Uint8Array(data));
      return task.promise.then(value => { if (active) setDocument(value); });
    }).catch(() => { if (active) { setError(true); setRendering(false); } });
    return () => { active = false; void task?.destroy().catch(() => {}); };
  }, [blob]);
  useEffect(() => {
    if (!document || !width || (reader && !height) || !canvas.current) return;
    let active = true;
    let task: RenderTask | undefined;
    const target = canvas.current;
    setRendering(true); setError(false); setText("");
    void document.getPage(page).then(async sheet => {
      if (!active) return;
      const natural = sheet.getViewport({ scale: 1 });
      const fitted = Math.min(width / natural.width, reader ? height / natural.height : 2, 2);
      const scale = fitted * zoom;
      const viewport = sheet.getViewport({ scale });
      const ratio = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(16_000_000 / (viewport.width * viewport.height)));
      target.width = Math.max(1, Math.floor(viewport.width * ratio)); target.height = Math.max(1, Math.floor(viewport.height * ratio));
      target.style.width = `${viewport.width}px`; target.style.height = `${viewport.height}px`;
      task = sheet.render({ canvas: target, viewport, transform: [ratio, 0, 0, ratio, 0, 0], annotationMode: AnnotationMode.ENABLE });
      await task.promise;
      const content = await sheet.getTextContent();
      if (active) { setText(content.items.map(item => "str" in item ? item.str : "").join(" ")); setRendering(false); }
    }).catch(() => { if (active) { setError(true); setRendering(false); } });
    return () => { active = false; task?.cancel(); target.width = 0; target.height = 0; };
  }, [document, page, zoom, width, height, reader]);

  const pageCaption = document && t("medical.files.pdfPage", { page, count: document.numPages });
  const previewError = error ? <ErrorState message={t("medical.files.pdfError")}
    action={<Button size="lg" variant="secondary" onClick={onRetry}>{t("common.retry")}</Button>} /> : null;
  const surface = <canvas key={`${page}-${zoom}-${width}-${height}`} ref={canvas} role="img" aria-label={name}
    className={reader ? "block max-w-none bg-white shadow-sm ring-1 ring-platforma-border" : undefined} />;
  const accessibleText = <p className="sr-only" data-testid="medical-pdf-text">{text}</p>;

  function stepPage(delta: number) {
    setPage(current => current + delta);
    host.current?.scrollTo(0, 0);
  }

  if (reader) {
    const zoomIndex = readerZoom.indexOf(zoom);
    const canTurnPage = document && document.numPages > 1;
    return <section className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="medical-pdf-preview" aria-busy={rendering}>
      {document && !error ? <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-platforma-border bg-surface-card px-3 py-1 sm:px-5">
        {canTurnPage ? <div className="flex items-center gap-1">
          <Button type="button" variant="ghost" size="icon" className="h-11 w-11"
            aria-label={t("pagination.previous")} disabled={page <= 1} onClick={() => stepPage(-1)}><ChevronLeft size={18} aria-hidden="true" /></Button>
          <span className="px-1 text-sm tabular-nums" aria-live="polite">{pageCaption}</span>
          <Button type="button" variant="ghost" size="icon" className="h-11 w-11"
            aria-label={t("pagination.next")} disabled={page >= document.numPages} onClick={() => stepPage(1)}><ChevronRight size={18} aria-hidden="true" /></Button>
        </div> : null}
        <div role="group" aria-label={t("medical.files.pdfZoom")} className="ml-auto flex items-center gap-1">
          <Button type="button" variant="ghost" size="icon" className="h-11 w-11"
            aria-label={t("medical.files.pdfZoomOut")} disabled={zoomIndex <= 0} onClick={() => setZoom(readerZoom[zoomIndex - 1])}><Minus size={18} aria-hidden="true" /></Button>
          <Button type="button" variant="ghost" size="sm" className="min-h-11 tabular-nums"
            aria-label={t("medical.files.pdfFitPage")} onClick={() => setZoom(1)}>
            {zoom === 1 ? t("medical.files.pdfFitPage") : `${zoom * 100}%`}
          </Button>
          <Button type="button" variant="ghost" size="icon" className="h-11 w-11"
            aria-label={t("medical.files.pdfZoomIn")} disabled={zoomIndex >= readerZoom.length - 1}
            onClick={() => setZoom(readerZoom[zoomIndex + 1])}><Plus size={18} aria-hidden="true" /></Button>
        </div>
      </div> : null}
      <div ref={host} tabIndex={0} role="region" aria-label={name} data-testid="medical-pdf-reader-viewport"
        className="relative min-h-0 flex-1 overflow-auto overscroll-contain bg-surface-muted p-2 sm:p-5 sm:[scrollbar-gutter:stable_both-edges]">
        <div className="flex min-h-full w-max min-w-full flex-col items-center sm:justify-center" hidden={!document || error}>
          {surface}
        </div>
        {rendering ? <div className="pointer-events-none absolute inset-0 grid place-items-center"><LoadingState /></div> : null}
        {previewError}
      </div>
      {accessibleText}
    </section>;
  }

  return <section ref={host} className="min-w-0 space-y-3" data-testid="medical-pdf-preview" aria-busy={rendering}>
    {document ? <div className="flex flex-wrap items-center gap-2">
      <Button size="lg" variant="secondary" disabled={page <= 1} onClick={() => setPage(value => value - 1)}>{t("pagination.previous")}</Button>
      <span className="text-sm" aria-live="polite">{pageCaption}</span>
      <Button size="lg" variant="secondary" disabled={page >= document.numPages} onClick={() => setPage(value => value + 1)}>{t("pagination.next")}</Button>
      <Select label={t("medical.files.pdfZoom")} value={zoom} onChange={event => setZoom(Number(event.target.value))}
        options={[1, 1.5, 2, 3].map(value => ({ value, label: `${value * 100}%` }))} />
    </div> : null}
    {rendering ? <LoadingState /> : null}
    {previewError}
    <div className="max-h-[65dvh] overflow-auto" hidden={!document || error} tabIndex={0} aria-label={name}>
      {surface}
    </div>
    {accessibleText}
  </section>;
}
