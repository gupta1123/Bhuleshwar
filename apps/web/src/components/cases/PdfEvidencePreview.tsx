"use client";

import React, { useEffect, useRef, useState } from "react";

import { apiFetch, buildApiUrl, getApiAccessToken } from "@/lib/api-client";
import { loadProtectedCasePreview, releaseProtectedPreview } from "@/lib/protected-preview";

export type PdfEvidencePreviewProps = {
  url: string;
  session?: CasePdfSession;
  fileSize?: number | null;
  pageNumber: number;
  zoom?: number;
  /** "width" fills the pane width (default); "page" shows the whole page at once. */
  fitMode?: "width" | "page";
  /** Extra clockwise rotation in degrees, a multiple of 90, for sideways scans. */
  rotation?: number;
  highlightText?: string | null;
  highlightQueries?: string[];
  highlightLabel?: string | null;
  highlightOccurrence?: number;
  highlightMode?: "text" | "row";
  searchPageStart?: number;
  searchPageEnd?: number;
  onHighlightPageChange?: (pageNumber: number) => void;
  onPageCountChange?: (pageCount: number) => void;
};

type PdfJsModule = typeof import("pdfjs-dist/legacy/build/pdf");
type PdfDocument = Awaited<ReturnType<PdfJsModule["getDocument"]>["promise"]>;
type PdfPage = Awaited<ReturnType<PdfDocument["getPage"]>>;
type HighlightBox = { left: number; top: number; width: number; height: number };

let pdfJsPromise: Promise<PdfJsModule> | null = null;

function loadPdfJs() {
  if (!pdfJsPromise) {
    pdfJsPromise = import("pdfjs-dist/legacy/build/pdf").then((lib) => {
      if (lib.GlobalWorkerOptions && !lib.GlobalWorkerOptions.workerSrc) {
        lib.GlobalWorkerOptions.workerSrc = new URL(
          "pdfjs-dist/build/pdf.worker.min.mjs",
          import.meta.url
        ).toString();
      }
      return lib;
    });
    pdfJsPromise.catch(() => {
      pdfJsPromise = null;
    });
  }
  return pdfJsPromise;
}

function normalizeSearchText(value: string) {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

// Text items of a page joined into one string so a query can span several items.
async function readPageText(page: PdfPage) {
  const content = await page.getTextContent();
  const spans: { start: number; end: number; item: (typeof content.items)[number] }[] = [];
  let text = "";
  for (const item of content.items) {
    const str = typeof item.str === "string" ? item.str : "";
    if (!str) continue;
    const start = text.length;
    text += str.toLowerCase();
    spans.push({ start, end: text.length, item });
    text += " ";
  }
  return { text, spans };
}

function findMatchRange(text: string, query: string, occurrence: number) {
  let from = 0;
  let found = -1;
  for (let seen = 0; seen <= Math.max(0, occurrence); seen += 1) {
    found = text.indexOf(query, from);
    if (found === -1) return null;
    from = found + query.length;
  }
  return { start: found, end: found + query.length };
}

// Owned by one case page. Its loading task survives the transition from the
// early file preview to the full document pane, including an in-flight download.
type PdfTask = ReturnType<PdfJsModule["getDocument"]>;
export class CasePdfSession {
  private current?: { url: string; controller: AbortController; task: Promise<PdfTask> };
  open(url: string, start: (signal: AbortSignal) => Promise<PdfTask>) {
    if (this.current?.url !== url) {
      this.clear();
      const controller = new AbortController();
      this.current = { url, controller, task: start(controller.signal) };
    }
    return this.current.task;
  }
  clear() {
    const entry = this.current;
    this.current = undefined;
    if (!entry) return;
    entry.controller.abort();
    void entry.task.then(task => task.destroy()).catch(() => {});
  }
}

async function openRangedPdf(lib: PdfJsModule, url: string, size: number, signal: AbortSignal) {
  const chunk = 512 * 1024;
  async function read(begin: number, end: number) {
    const response = await apiFetch(url, { signal, cache: "no-store", headers: { Range: `bytes=${begin}-${end - 1}` } });
    if (response.headers.get("content-type")?.split(";")[0] !== "application/pdf" ||
        (response.status !== 200 && (response.status !== 206 ||
          response.headers.get("content-range") !== `bytes ${begin}-${end - 1}/${size}`))) {
      throw new Error("Invalid PDF range.");
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length !== (response.status === 200 ? size : end - begin)) throw new Error("Incomplete PDF range.");
    return bytes;
  }
  const first = await read(0, Math.min(size, chunk));
  signal.throwIfAborted();
  if (first.length === size) return lib.getDocument({ data: first, isEvalSupported: false });
  const transport = new lib.PDFDataRangeTransport(size, first);
  const task = lib.getDocument({ range: transport, length: size, rangeChunkSize: chunk, disableAutoFetch: true, isEvalSupported: false });
  transport.requestDataRange = (begin, end) => {
    void read(begin, end).then(bytes => {
      if (!signal.aborted) transport.onDataRange(begin, bytes.length === size ? bytes.slice(begin, end) : bytes);
    }).catch(() => { if (!signal.aborted) void task.destroy().catch(() => {}); });
  };
  return task;
}

export function PdfEvidencePreview({
  url,
  session,
  fileSize,
  pageNumber = 1,
  zoom = 1,
  fitMode = "width",
  rotation = 0,
  highlightText,
  highlightQueries,
  highlightOccurrence = 0,
  searchPageStart,
  searchPageEnd,
  onHighlightPageChange,
  onPageCountChange,
}: PdfEvidencePreviewProps) {
  const rawQuery = (highlightText || highlightQueries?.[0] || "").trim();
  const query = normalizeSearchText(rawQuery);
  const shouldSearch =
    query.length >= 2 && query !== "not detected" && query !== "-" && query.length <= 120;
  const safeZoom = Number.isFinite(zoom) ? Math.min(3, Math.max(0.75, zoom)) : 1;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const onPageCountChangeRef = useRef(onPageCountChange);
  const onHighlightPageChangeRef = useRef(onHighlightPageChange);
  useEffect(() => {
    onPageCountChangeRef.current = onPageCountChange;
    onHighlightPageChangeRef.current = onHighlightPageChange;
  });

  const [pdf, setPdf] = useState<{ url: string; doc: PdfDocument } | null>(null);
  const [fallback, setFallback] = useState<{ source: string; url: string } | null>(null);
  const [loadError, setLoadError] = useState("");
  const [retry, setRetry] = useState(0);
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });
  const containerWidth = containerSize.width;
  const safeRotation = ((Math.round(rotation / 90) * 90) % 360 + 360) % 360;
  const [pageSize, setPageSize] = useState<{ width: number; height: number } | null>(null);
  const [boxes, setBoxes] = useState<HighlightBox[]>([]);
  const scannedKeyRef = useRef("");

  // Load the document once per url. Any failure drops back to the browser's own viewer below.
  useEffect(() => {
    let cancelled = false;
    const owner = session ?? new CasePdfSession();
    let fallbackUrl: string | undefined;
    const controller = new AbortController();
    const protectedPath = url.match(/^\/api\/cases\/([a-zA-Z0-9-]+)\/files\?fileId=([a-zA-Z0-9-]+)&content=1&stream=pdf$/);
    const organization = sessionStorage.getItem("kalika-access-organization");
    setLoadError("");
    setPdf(null);
    setFallback(null);
    void (async () => {
      try {
        const [lib, token] = await Promise.all([loadPdfJs(), protectedPath ? getApiAccessToken() : null]);
        if (cancelled) return;
        const task = await owner.open(url, async signal => {
          if (protectedPath && fileSize && fileSize > 4 * 1024 * 1024) return openRangedPdf(lib, url, fileSize, signal);
          return lib.getDocument({ url: protectedPath ? buildApiUrl(url) : url, isEvalSupported: false, disableRange: true,
            ...(protectedPath ? { httpHeaders: {
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
              ...(organization ? { "X-Kalika-Organization": organization } : {}),
            } } : {}),
          });
        });
        const doc = await task.promise;
        if (cancelled) return;
        setPdf({ url, doc });
        onPageCountChangeRef.current?.(doc.numPages);
      } catch {
        if (cancelled) return;
        owner.clear();
        try {
          fallbackUrl = protectedPath ? await loadProtectedCasePreview(protectedPath[1], protectedPath[2],
            url.replace("&stream=pdf", ""), controller.signal) : url;
          if (!cancelled) setFallback({ source: url, url: fallbackUrl });
          else if (protectedPath) releaseProtectedPreview(fallbackUrl);
        } catch {
          if (!cancelled) setLoadError("Could not open the PDF.");
        }
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
      if (!session) owner.clear();
      if (protectedPath && fallbackUrl) releaseProtectedPreview(fallbackUrl);
      scannedKeyRef.current = "";
    };
  }, [url, retry, session, fileSize]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const observer = new ResizeObserver(([entry]) => {
      setContainerSize({
        width: Math.floor(entry?.contentRect.width ?? container.clientWidth),
        height: Math.floor(entry?.contentRect.height ?? container.clientHeight),
      });
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  const doc = pdf?.url === url ? pdf.doc : null;
  const usingFallback = fallback?.source === url;

  // If the evidence text is not on this page, look through the document's page range once per query.
  useEffect(() => {
    if (!doc || !shouldSearch) return;
    const key = `${url}|${query}|${searchPageStart ?? ""}|${searchPageEnd ?? ""}`;
    if (scannedKeyRef.current === key) return;
    scannedKeyRef.current = key;

    let cancelled = false;
    (async () => {
      const first = Math.max(1, searchPageStart ?? 1);
      const last = Math.min(doc.numPages, searchPageEnd ?? doc.numPages);
      const order: number[] = [];
      for (let page = pageNumber; page <= last; page += 1) order.push(page);
      for (let page = first; page < pageNumber; page += 1) order.push(page);
      for (const page of order) {
        if (cancelled) return;
        const { text } = await readPageText(await doc.getPage(page));
        if (cancelled) return;
        if (text.includes(query)) {
          if (page !== pageNumber) onHighlightPageChangeRef.current?.(page);
          return;
        }
      }
    })().catch(() => undefined);

    return () => {
      cancelled = true;
      scannedKeyRef.current = "";
    };
    // pageNumber is deliberately left out: the scan runs per query, not on every page turn.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, url, query, shouldSearch, searchPageStart, searchPageEnd]);

  // Draw the current page and, when there is a query, the highlight boxes on top of it.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!doc || !canvas || containerWidth <= 0) return;

    let cancelled = false;
    let renderTask: { cancel(): void } | null = null;

    (async () => {
      const page = await doc.getPage(Math.min(Math.max(1, pageNumber), doc.numPages));
      if (cancelled) return;

      const pageRotation = ((page.rotate || 0) + safeRotation) % 360;
      const base = page.getViewport({ scale: 1, rotation: pageRotation });
      const widthScale = Math.max(280, containerWidth - 2) / base.width;
      // Whole-page fit also has to respect the pane height (minus a little breathing room).
      const fitScale =
        fitMode === "page" && containerSize.height > 0
          ? Math.min(widthScale, Math.max(200, containerSize.height - 8) / base.height)
          : widthScale;
      const cssScale = fitScale * safeZoom;
      const viewport = page.getViewport({ scale: cssScale, rotation: pageRotation });
      const pixelRatio = Math.min(2, window.devicePixelRatio || 1);
      const renderViewport = page.getViewport({
        scale: cssScale * pixelRatio,
        rotation: pageRotation,
      });

      const context = canvas.getContext("2d");
      if (!context) return;
      canvas.width = Math.round(renderViewport.width);
      canvas.height = Math.round(renderViewport.height);
      setPageSize({ width: viewport.width, height: viewport.height });

      const task = page.render({ canvasContext: context, viewport: renderViewport });
      renderTask = task;
      await task.promise;
      if (cancelled) return;

      if (!shouldSearch) {
        setBoxes([]);
        return;
      }

      const { Util } = await loadPdfJs();
      const { text, spans } = await readPageText(page);
      if (cancelled) return;
      const range = findMatchRange(text, query, highlightOccurrence);
      if (!range) {
        setBoxes([]);
        return;
      }

      setBoxes(
        spans
          .filter((span) => span.end > range.start && span.start < range.end)
          .map(({ item }) => {
            // (a,b) runs along the text and (c,d) up its height, in rotated page space.
            const [a, b, c, d, e, f] = Util.transform(viewport.transform, item.transform);
            const run = Math.hypot(a, b) || 1;
            const advanceX = (a / run) * item.width * cssScale;
            const advanceY = (b / run) * item.width * cssScale;
            const xs = [e, e + advanceX, e + advanceX + c, e + c];
            const ys = [f, f + advanceY, f + advanceY + d, f + d];
            const left = Math.min(...xs);
            const top = Math.min(...ys);
            return {
              left,
              top,
              width: Math.max(...xs) - left,
              height: Math.max(...ys) - top,
            };
          })
      );
    })().catch((error) => {
      if (cancelled || (error as { name?: string })?.name === "RenderingCancelledException") return;
      setLoadError("Could not render this PDF page.");
    });

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [
    doc,
    pageNumber,
    safeZoom,
    containerWidth,
    containerSize.height,
    fitMode,
    safeRotation,
    shouldSearch,
    query,
    highlightOccurrence,
  ]);

  // A new page, file, rotation or fit mode starts at the top-left, not wherever the last page was scrolled.
  useEffect(() => {
    containerRef.current?.scrollTo({ top: 0, left: 0 });
  }, [url, pageNumber, safeRotation, fitMode]);

  if (loadError) return <div role="alert">{loadError} <button onClick={() => { session?.clear(); setRetry(value => value + 1); }}>Retry preview</button></div>;
  if (usingFallback) {
    const zoomParam = Math.round(safeZoom * 100);
    const view = zoomParam === 100 ? "view=FitH" : `zoom=${zoomParam}`;
    const search = shouldSearch ? `&search=${encodeURIComponent(rawQuery)}` : "";
    return (
      <div className="relative w-full h-full min-h-[400px] bg-[#ede6d9] flex flex-col">
        <iframe
          src={`${fallback!.url}#page=${pageNumber}&${view}${search}&toolbar=0&navpanes=0`}
          className="w-full h-full min-h-[400px] border-0 bg-white flex-1"
          title="PDF Preview"
        />
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className="relative w-full h-full min-h-[400px] bg-[#ede6d9] overflow-auto"
      data-highlight={shouldSearch ? rawQuery : undefined}
      data-zoom={Math.round(safeZoom * 100)}
    >
      {!doc && (
        <div className="flex h-full min-h-[400px] items-center justify-center text-sm text-neutral-500">
          Loading PDF…
        </div>
      )}
      <div
        className="relative mx-auto bg-white"
        style={{
          width: pageSize?.width,
          height: pageSize?.height,
          display: doc ? "block" : "none",
        }}
      >
        <canvas
          ref={canvasRef}
          style={{ width: pageSize?.width, height: pageSize?.height, display: "block" }}
        />
        {boxes.map((box, index) => (
          <div
            key={index}
            className="pointer-events-none absolute rounded-sm bg-yellow-300/50 ring-1 ring-yellow-500/70"
            style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
          />
        ))}
      </div>
    </div>
  );
}
