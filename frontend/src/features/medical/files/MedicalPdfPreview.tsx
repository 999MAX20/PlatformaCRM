import { ChevronLeft, ChevronRight, Minus, Plus } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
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

const zoomLevels = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];

type PreviewProps = { blob: Blob; name: string; onRetry: () => void; reader?: boolean };

export default function MedicalPdfPreview({ blob, name, onRetry, reader = false }: PreviewProps) {
  const { t } = useI18n();
  const [loaded, setLoaded] = useState<{ blob: Blob; pdf: PDFDocumentProxy; aspect: number }>();
  const [failed, setFailed] = useState<Blob>();
  useEffect(() => {
    let active = true;
    let task: ReturnType<typeof loadMedicalPdf> | undefined;
    void blob.arrayBuffer().then(async data => {
      if (!active) return;
      task = loadMedicalPdf(new Uint8Array(data));
      const pdf = await task.promise;
      const first = (await pdf.getPage(1)).getViewport({ scale: 1 });
      if (active) setLoaded({ blob, pdf, aspect: first.width / first.height });
    }).catch(() => { if (active) setFailed(blob); });
    return () => { active = false; void task?.destroy().catch(() => {}); };
  }, [blob]);

  function renderError() {
    setFailed(blob);
  }

  if (failed === blob) return <ErrorState message={t("medical.files.pdfError")}
    action={<Button variant="secondary" onClick={onRetry}>{t("common.retry")}</Button>} />;

  if (!loaded || loaded.blob !== blob) return <LoadingState />;
  const { pdf, aspect } = loaded;
  return reader
    ? <ContinuousReader key={pdf.fingerprints[0]} pdf={pdf} aspect={aspect} name={name} onError={renderError} />
    : <SinglePageReader key={pdf.fingerprints[0]} pdf={pdf} name={name} onError={renderError} />;
}

function PdfCanvas({ pdf, page, width, name, current, onError }: {
  pdf: PDFDocumentProxy; page: number; width: number; name: string; current: boolean; onError: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const fail = useRef(onError);
  fail.current = onError;
  const [text, setText] = useState("");
  const [rendering, setRendering] = useState(true);
  useEffect(() => {
    const target = canvas.current;
    if (!width || !target) return;
    let active = true;
    let task: RenderTask | undefined;
    setRendering(true);
    void pdf.getPage(page).then(async sheet => {
      if (!active) return;
      const natural = sheet.getViewport({ scale: 1 });
      const viewport = sheet.getViewport({ scale: width / natural.width });
      const ratio = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(16_000_000 / (viewport.width * viewport.height)));
      target.width = Math.max(1, Math.floor(viewport.width * ratio));
      target.height = Math.max(1, Math.floor(viewport.height * ratio));
      target.style.height = `${viewport.height}px`;
      task = sheet.render({ canvas: target, viewport, transform: [ratio, 0, 0, ratio, 0, 0], annotationMode: AnnotationMode.ENABLE });
      await task.promise;
      const content = await sheet.getTextContent();
      if (active) {
        setText(content.items.map(item => "str" in item ? item.str : "").join(" "));
        setRendering(false);
      }
    }).catch(() => { if (active) fail.current(); });
    return () => { active = false; task?.cancel(); target.width = 0; target.height = 0; };
  }, [pdf, page, width]);

  return <>
    <canvas ref={canvas} role="img" aria-label={name} className="block w-full" hidden={rendering} />
    {rendering && <div className="absolute inset-0 grid place-items-center"><LoadingState /></div>}
    <p className="sr-only" data-testid={current ? "medical-pdf-text" : undefined}>{text}</p>
  </>;
}

function useReaderSize() {
  const host = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    if (!host.current) return;
    const observer = new ResizeObserver(([entry]) => {
      const width = Math.floor(entry.contentRect.width);
      const height = Math.floor(entry.contentRect.height);
      setSize(previous => previous.width === width && previous.height === height ? previous : { width, height });
    });
    observer.observe(host.current);
    return () => observer.disconnect();
  }, []);
  return { host, ...size };
}

function ContinuousReader({ pdf, name, aspect, onError }: {
  pdf: PDFDocumentProxy; name: string; aspect: number; onError: () => void;
}) {
  const { t } = useI18n();
  const { host, width, height } = useReaderSize();
  const stack = useRef<HTMLOListElement>(null);
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [fitPage, setFitPage] = useState(false);
  const [nearby, setNearby] = useState(() => new Set([1]));
  const base = fitPage ? Math.min(width, height * aspect) : Math.min(width, 960);
  const pageWidth = Math.max(0, Math.round(base * zoom));
  const zoomIndex = zoomLevels.indexOf(zoom);
  const count = pdf.numPages;

  useEffect(() => {
    const viewport = host.current;
    if (!viewport || !stack.current) return;
    const observer = new IntersectionObserver(entries => {
      setNearby(previous => {
        const next = new Set(previous);
        for (const entry of entries) {
          const sheet = Number((entry.target as HTMLElement).dataset.pageNumber);
          if (entry.isIntersecting) next.add(sheet); else next.delete(sheet);
        }
        return next;
      });
    }, { root: viewport, rootMargin: "500px 0px" });
    for (const sheet of stack.current.children) observer.observe(sheet);
    return () => observer.disconnect();
  }, [host, count]);

  useLayoutEffect(() => {
    if (host.current && stack.current) {
      const sheet = stack.current.children[page - 1] as HTMLElement | undefined;
      if (sheet) host.current.scrollTop = sheet.offsetTop;
    }
    // Keep the active page when the reader's scale changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageWidth, host]);

  function step(next: number) {
    const sheet = stack.current?.children[next - 1] as HTMLElement | undefined;
    if (host.current && sheet) {
      host.current.scrollTop = sheet.offsetTop;
      setPage(next);
    }
  }

  function onScroll() {
    const viewport = host.current;
    const sheets = stack.current?.children;
    if (!viewport || !sheets?.length) return;
    if (viewport.scrollTop > 0 && viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - 2) {
      setPage(sheets.length);
      return;
    }
    const anchor = viewport.scrollTop + 24;
    let lower = 0;
    let upper = sheets.length - 1;
    while (lower < upper) {
      const mid = Math.ceil((lower + upper) / 2);
      if ((sheets[mid] as HTMLElement).offsetTop <= anchor) lower = mid;
      else upper = mid - 1;
    }
    setPage(lower + 1);
  }

  return <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-control border border-platforma-border"
    data-testid="medical-pdf-preview">
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-platforma-border bg-surface-card px-2 py-1"
      aria-label={t("medical.files.pdfZoom")}>
      <div className="flex items-center">
        <Button variant="ghost" size="icon" aria-label={t("pagination.previous")}
          disabled={page <= 1} onClick={() => step(page - 1)}><ChevronLeft size={18} aria-hidden /></Button>
        <span className="px-1 text-sm tabular-nums" aria-live="polite">{t("medical.files.pdfPage", { page, count })}</span>
        <Button variant="ghost" size="icon" aria-label={t("pagination.next")}
          disabled={page >= count} onClick={() => step(page + 1)}><ChevronRight size={18} aria-hidden /></Button>
      </div>
      <div className="flex items-center">
        <Button variant="ghost" size="icon" aria-label={t("medical.files.pdfZoomOut")} disabled={zoomIndex === 0}
          onClick={() => setZoom(zoomLevels[zoomIndex - 1])}><Minus size={18} aria-hidden /></Button>
        <Button variant="ghost" size="sm" aria-label={t(fitPage ? "medical.files.pdfFitWidth" : "medical.files.pdfFitPage")}
          onClick={() => { setFitPage(value => !value); setZoom(1); }}>
          {zoom === 1 ? t(fitPage ? "medical.files.pdfFitWidth" : "medical.files.pdfFitPage") : `${zoom * 100}%`}
        </Button>
        <Button variant="ghost" size="icon" aria-label={t("medical.files.pdfZoomIn")} disabled={zoomIndex === zoomLevels.length - 1}
          onClick={() => setZoom(zoomLevels[zoomIndex + 1])}><Plus size={18} aria-hidden /></Button>
      </div>
    </div>
    <div ref={host} tabIndex={0} role="region" aria-label={name} data-testid="medical-pdf-reader-viewport" onScroll={onScroll}
      className="platforma-focus-ring relative min-h-0 flex-1 overflow-auto overscroll-contain bg-surface-muted p-2 sm:p-4 sm:[scrollbar-gutter:stable_both-edges]">
      <ol ref={stack} className="mx-auto flex w-max min-w-full flex-col items-center gap-3">
        {Array.from({ length: count }, (_, index) => {
          const number = index + 1;
          return <li key={number} data-page-number={number} className="relative shrink-0 bg-surface-card shadow-sm ring-1 ring-platforma-border"
            style={{ width: pageWidth, minHeight: pageWidth / aspect }}>
            {pageWidth > 0 && (nearby.has(number) || page === number) &&
              <PdfCanvas pdf={pdf} page={number} width={pageWidth} name={`${name} · ${t("medical.files.pdfPage", { page: number, count })}`}
                current={number === page} onError={onError} />}
          </li>;
        })}
      </ol>
    </div>
  </section>;
}

function SinglePageReader({ pdf, name, onError }: { pdf: PDFDocumentProxy; name: string; onError: () => void }) {
  const { t } = useI18n();
  const { host, width } = useReaderSize();
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(1);
  const pageWidth = Math.min(width, 960) * zoom;
  return <section ref={host} className="min-w-0 space-y-3" data-testid="medical-pdf-preview">
    <div className="flex flex-wrap items-center gap-2">
      <Button size="lg" variant="secondary" disabled={page <= 1} onClick={() => setPage(value => value - 1)}>{t("pagination.previous")}</Button>
      <span className="text-sm" aria-live="polite">{t("medical.files.pdfPage", { page, count: pdf.numPages })}</span>
      <Button size="lg" variant="secondary" disabled={page >= pdf.numPages} onClick={() => setPage(value => value + 1)}>{t("pagination.next")}</Button>
      <Select label={t("medical.files.pdfZoom")} value={zoom} onChange={event => setZoom(Number(event.target.value))}
        options={[1, 1.5, 2, 3].map(value => ({ value, label: `${value * 100}%` }))} />
    </div>
    <div className="max-h-[65dvh] overflow-auto" tabIndex={0} aria-label={name}>
      <div className="relative min-h-12" style={{ width: pageWidth }}>
        <PdfCanvas key={page} pdf={pdf} page={page} width={pageWidth} name={name} current onError={onError} />
      </div>
    </div>
  </section>;
}
