import { ProviderError, type ProviderProblemKind } from "../../providers/types.ts";
import type { DetectedCode } from "../../redaction/barcodes.ts";
import {
  LayoutUnusableError,
  type LayoutPage,
  type OcrLayout,
  parseLayout,
} from "../../redaction/layout.ts";
import { encodeRasterAs } from "../../redaction/raster.ts";
import type { KnownValue } from "../../redaction/redactImage.ts";
import { pageWordsOf } from "../../redaction/words.ts";
import type { ItemTarget } from "../layer.ts";
import {
  type ChunkLayoutInput,
  PDF_CHUNK_CONCURRENCY,
  type PdfChunk,
  splitPdfForOcr,
  yieldEventLoop,
} from "../pdfChunks.ts";
import { type OpenedPdf, openPdf, PagePdfBuilder } from "../pdfPages.ts";
import { openPdfWorkerSession, type WorkerRenderedPage } from "../pdfWorkerPool.ts";
import { regionOf } from "./image.ts";
import {
  analysePicture,
  analysePreparedPicture,
  paintItems,
  type PictureAnalysis,
  pictureItem,
  stillShows,
  unreadRasterAnalysis,
  valuesIn,
} from "./pictures.ts";
import type { DeidentifyContext, FormatHandler } from "./shared.ts";

/** Largest single PDF payload sent without splitting when splitting is unavailable. */
export const MAX_DIRECT_PDF_BYTES = 20 * 1024 * 1024;
/**
 * 150 DPI for native-PDF detection (4x fewer pixels than 300 DPI): OCR reads the native PDF
 * directly, so the local raster is only needed for QR/barcode scanning and gap padding.
 * Image-only providers (Reducto, AWS Textract), previews, and scrubbed PDF export keep 300 DPI.
 */
const DETECT_DIRECT_SCALE = 150 / 72;
/** How far a page's shape as the reader measured it may stray from the page as drawn here. */
const MAX_ASPECT_DRIFT = 0.05;
const PDF_UNITS: ReadonlyArray<string> = ["pixel", "inch", "point"];
const OUTAGES: ReadonlySet<ProviderProblemKind> = new Set([
  "auth",
  "busy",
  "failing",
  "timeout",
  "unreachable",
]);

/** A service outage stops remaining chunks immediately so every unread page fails closed quickly. */
const isOutage = (cause: unknown): boolean => {
  if (cause instanceof LayoutUnusableError) return false;
  if (cause instanceof ProviderError) return OUTAGES.has(cause.kind);
  if (!(cause instanceof Error)) return true;
  return cause instanceof TypeError || cause.name === "TimeoutError" || cause.name === "AbortError";
};

const reasonOf = (cause: unknown): string => {
  const said = cause instanceof Error ? cause.message : "";
  return said.length > 0 && said.length < 300 ? said : "The PDF could not be read.";
};

const kindOfError = (cause: unknown): { readonly kind: string; readonly status?: number } => {
  if (cause instanceof ProviderError) {
    return cause.status === undefined
      ? { kind: cause.kind }
      : { kind: cause.kind, status: cause.status };
  }
  if (cause instanceof LayoutUnusableError) return { kind: "layout" };
  if (cause instanceof Error && (cause.name === "TimeoutError" || cause.name === "AbortError")) {
    return { kind: "timeout" };
  }
  return { kind: "unknown" };
};

type PageOcrOutcome =
  | {
      readonly ok: true;
      readonly layoutPage: LayoutPage;
      readonly text: string;
      readonly handwritten: OcrLayout["handwritten"];
    }
  | { readonly ok: false; readonly warning: string };

/**
 * Reads a native PDF chunk and checks that every returned page matches the PDF's own geometry.
 */
const readPdfChunk = async (
  chunk: PdfChunk,
  pdf: OpenedPdf,
  context: DeidentifyContext,
): Promise<ChunkLayoutInput> => {
  const reader = context.reader;
  if (reader === undefined) {
    throw new ProviderError("No reading service is configured.", { kind: "misconfigured" });
  }
  const answer = await reader.readLayout(chunk.bytes, "application/pdf");
  if (typeof answer.text !== "string") {
    throw new LayoutUnusableError("The reading service gave no text.");
  }
  if (answer.layout === undefined || answer.layout === null) {
    throw new LayoutUnusableError("The reading service gave no word positions for the PDF.");
  }
  const layout = parseLayout(answer.text, answer.layout, { allowedUnits: PDF_UNITS });
  if (layout.pages.length !== chunk.pageCount) {
    throw new LayoutUnusableError("The reading service did not return every page of the PDF.");
  }
  const byNumber = new Map(layout.pages.map((page) => [page.page, page] as const));
  const pages: Array<LayoutPage> = [];
  for (let localIndex = 0; localIndex < chunk.pageCount; localIndex += 1) {
    const page = byNumber.get(localIndex + 1);
    if (page === undefined) {
      throw new LayoutUnusableError("The reading service skipped a page of the PDF.");
    }
    const size = await pdf.pageSize(chunk.startPage + localIndex);
    const read = page.width / page.height;
    const drawn = size.width / size.height;
    if (Math.abs(read - drawn) / Math.max(read, drawn) > MAX_ASPECT_DRIFT) {
      throw new LayoutUnusableError("The reading service measured a different page shape.");
    }
    pages.push(page);
  }
  return {
    startPage: chunk.startPage,
    text: answer.text,
    pages,
    handwritten: layout.handwritten,
  };
};

/**
 * PDFs: sent natively to PDF-capable reading services (chunked when large, without PNG fallback),
 * while image-only providers (Reducto, AWS Textract) receive rendered page PNGs. Page rendering
 * and QR/barcode scanning run off the main thread in a worker pool and overlap with OCR chunks.
 */
export const pdfHandler: FormatHandler = {
  family: "pdf",
  extensions: [".pdf"],
  revision: 3,
  detect: async (file, context, mode) => {
    const imageOnly = context.reader?.supportsPdfLayout === false;
    const renderOptions =
      !imageOnly && context.pdf?.scale === undefined
        ? { ...context.pdf, scale: DETECT_DIRECT_SCALE }
        : context.pdf;
    const pdf = await openPdf(file.bytes, renderOptions);
    const scanCodes = context.policy?.codes !== "off";
    const workers = await openPdfWorkerSession(file.bytes, pdf.pageCount, renderOptions);
    try {
      const renderPage = async (page: number, withCodes: boolean): Promise<WorkerRenderedPage> => {
        if (workers !== null) return workers.renderPage(page, { scanCodes: withCodes });
        return pdf.renderPage(page);
      };

      const warnings = new Set<string>();
      const pages: Array<PictureAnalysis | undefined> = Array.from({ length: pdf.pageCount });
      const outcomes: Array<PageOcrOutcome | undefined> = Array.from({ length: pdf.pageCount });
      const cachedCodes: Array<ReadonlyArray<DetectedCode> | undefined> = Array.from({
        length: pdf.pageCount,
      });

      const analyseDirectPage = async (
        page: number,
        outcome: PageOcrOutcome,
        known: ReadonlyArray<KnownValue>,
        reuseCodes: boolean,
      ): Promise<PictureAnalysis> => {
        const rendered = await renderPage(page, scanCodes && !reuseCodes);
        const codes = reuseCodes ? cachedCodes[page] : rendered.codes;
        if (!reuseCodes && rendered.codes !== undefined) cachedCodes[page] = rendered.codes;
        if (!outcome.ok) {
          return unreadRasterAnalysis(rendered.raster, outcome.warning, context, codes);
        }
        const prepared = pageWordsOf(outcome.layoutPage, outcome.handwritten, {
          width: rendered.raster.width,
          height: rendered.raster.height,
        });
        // Native PDF OCR reads at 300 DPI while local detection renders at 150 DPI; record the
        // reader's 300-DPI page height so minWordHeight stays calibrated to what OCR saw.
        const readerHeight =
          outcome.layoutPage.unit === "inch"
            ? outcome.layoutPage.height * 300
            : outcome.layoutPage.unit === "point"
              ? outcome.layoutPage.height * (300 / 72)
              : outcome.layoutPage.height;
        return analysePreparedPicture(
          rendered.raster,
          { page: { ...prepared, readerHeight }, text: outcome.text },
          context,
          known,
          codes,
        );
      };

      if (imageOnly) {
        // Image-only layout providers (Reducto, AWS Textract): page PNGs, rendered off-thread.
        const values: Array<KnownValue> = [];
        for (let page = 0; page < pdf.pageCount; page += 1) {
          const rendered = await renderPage(page, false);
          const analysis = await analysePicture(
            await encodeRasterAs(rendered.raster, "png"),
            context,
            values,
          );
          pages[page] = analysis;
          values.push(...valuesIn(analysis));
          await yieldEventLoop();
        }
        for (let page = 0; page < pages.length; page += 1) {
          if (stillShows(pages[page] as PictureAnalysis, values)) {
            const rendered = await renderPage(page, false);
            pages[page] = await analysePicture(
              await encodeRasterAs(rendered.raster, "png"),
              context,
              values,
            );
            await yieldEventLoop();
          }
        }
      } else if (context.reader === undefined) {
        for (let page = 0; page < pdf.pageCount; page += 1) {
          pages[page] = await analyseDirectPage(
            page,
            { ok: false, warning: "no-reader" },
            [],
            false,
          );
          await yieldEventLoop();
        }
      } else {
        // Native PDF path: split when large, run OCR chunks concurrently, and pipeline each
        // chunk's off-thread page rendering & barcode scanning as soon as its OCR returns.
        let chunks: ReadonlyArray<PdfChunk>;
        let splitFailure: string | undefined;
        try {
          chunks = await splitPdfForOcr(file.bytes, pdf.pageCount, {
            maxPages: context.pdf?.chunkMaxPages,
            maxBytes: context.pdf?.chunkMaxBytes,
          });
        } catch (cause) {
          if (file.bytes.length <= MAX_DIRECT_PDF_BYTES) {
            chunks = [{ startPage: 0, pageCount: pdf.pageCount, bytes: file.bytes }];
          } else {
            chunks = [];
            splitFailure = reasonOf(cause);
            context.onOcrFailure?.({
              mediaType: "application/pdf",
              bytes: file.bytes.length,
              totalPages: pdf.pageCount,
              durationMs: 0,
              kind: "split",
              message: splitFailure,
            });
          }
        }

        if (splitFailure !== undefined) {
          for (let page = 0; page < pdf.pageCount; page += 1) {
            pages[page] = await analyseDirectPage(
              page,
              { ok: false, warning: `unread-picture: ${splitFailure}` },
              [],
              false,
            );
            await yieldEventLoop();
          }
        } else {
          // Bounded page-analysis queue keeps memory flat (~2–3 pages in flight) while
          // overlapping worker rendering + barcode scanning with in-flight OCR chunks.
          const pageWorkConcurrency = workers?.concurrency ?? 1;
          const queuedPages: Array<number> = [];
          const activePageTasks = new Set<Promise<void>>();
          const drainPageQueue = () => {
            while (queuedPages.length > 0 && activePageTasks.size < pageWorkConcurrency) {
              const page = queuedPages.shift() as number;
              const outcome = outcomes[page] as PageOcrOutcome;
              const task = analyseDirectPage(page, outcome, [], false)
                .then((analysis) => {
                  pages[page] = analysis;
                })
                .finally(() => {
                  activePageTasks.delete(task);
                  drainPageQueue();
                });
              activePageTasks.add(task);
            }
          };
          const enqueuePages = (startPage: number, count: number) => {
            for (let offset = 0; offset < count; offset += 1) {
              queuedPages.push(startPage + offset);
            }
            drainPageQueue();
          };

          let outageReason: string | undefined;
          let nextChunk = 0;
          const ocrWorker = async (): Promise<void> => {
            while (nextChunk < chunks.length) {
              const chunk = chunks[nextChunk] as PdfChunk;
              nextChunk += 1;
              if (outageReason !== undefined) {
                for (let offset = 0; offset < chunk.pageCount; offset += 1) {
                  outcomes[chunk.startPage + offset] = {
                    ok: false,
                    warning: `unread-picture: ${outageReason}`,
                  };
                }
                enqueuePages(chunk.startPage, chunk.pageCount);
                continue;
              }
              const started = performance.now();
              try {
                const result = await readPdfChunk(chunk, pdf, context);
                result.pages.forEach((layoutPage, localIndex) => {
                  outcomes[chunk.startPage + localIndex] = {
                    ok: true,
                    layoutPage,
                    text: result.text,
                    handwritten: result.handwritten,
                  };
                });
              } catch (cause) {
                const durationMs = Math.round(performance.now() - started);
                const reason = reasonOf(cause);
                const meta = kindOfError(cause);
                context.onOcrFailure?.({
                  mediaType: "application/pdf",
                  bytes: chunk.bytes.length,
                  startPage: chunk.startPage,
                  pageCount: chunk.pageCount,
                  totalPages: pdf.pageCount,
                  durationMs,
                  kind: meta.kind,
                  ...(meta.status === undefined ? {} : { status: meta.status }),
                  message: reason,
                });
                if (isOutage(cause)) outageReason ??= reason;
                for (let offset = 0; offset < chunk.pageCount; offset += 1) {
                  outcomes[chunk.startPage + offset] = {
                    ok: false,
                    warning: `unread-picture: ${reason}`,
                  };
                }
              }
              enqueuePages(chunk.startPage, chunk.pageCount);
            }
          };

          await Promise.all(
            Array.from({ length: Math.min(PDF_CHUNK_CONCURRENCY, chunks.length) }, () =>
              ocrWorker(),
            ),
          );
          while (queuedPages.length > 0 || activePageTasks.size > 0) {
            await Promise.all(activePageTasks);
          }

          // Cross-page pass: any value found on one page is marked on every other page that
          // still shows it. Reuses cached barcode results so ZXing does not re-run.
          const values = pages.flatMap((analysis) =>
            analysis === undefined ? [] : valuesIn(analysis),
          );
          if (values.length > 0) {
            for (let page = 0; page < pages.length; page += 1) {
              const analysis = pages[page];
              const outcome = outcomes[page];
              if (
                analysis !== undefined &&
                outcome !== undefined &&
                outcome.ok &&
                stillShows(analysis, values)
              ) {
                pages[page] = await analyseDirectPage(page, outcome, values, true);
                await yieldEventLoop();
              }
            }
          }
        }
      }

      const items = pages.flatMap((analysis, page) => {
        if (analysis === undefined) return [];
        for (const warning of analysis.warnings) warnings.add(warning);
        return analysis.findings.map((finding) =>
          pictureItem(finding, { type: "region", page, polygon: finding.polygon }, mode),
        );
      });
      return { items, warnings: [...warnings] };
    } finally {
      await workers?.close();
      await pdf.close();
    }
  },
  apply: async (file, items, context) => {
    const pdf = await openPdf(file.bytes, context.pdf);
    const workers = await openPdfWorkerSession(file.bytes, pdf.pageCount, context.pdf);
    try {
      const replacements = new Map<string, string>();
      const builder = new PagePdfBuilder();
      const renderAt = (page: number) =>
        workers !== null ? workers.renderPage(page, { scanCodes: false }) : pdf.renderPage(page);
      // Prefetch 1 page ahead on the worker thread while async zlib.deflate compresses the current page.
      let nextRender = pdf.pageCount > 0 ? renderAt(0) : undefined;
      for (let page = 0; page < pdf.pageCount; page += 1) {
        const rendered = await (nextRender as Promise<WorkerRenderedPage>);
        nextRender = page + 1 < pdf.pageCount ? renderAt(page + 1) : undefined;
        const boxes = items.flatMap((item) => {
          const polygon = regionOf(item, page);
          return polygon === undefined ? [] : [{ ...item, polygon }];
        });
        await builder.addPage(
          paintItems(rendered.raster, boxes, context, replacements),
          rendered.widthPoints,
          rendered.heightPoints,
        );
        await yieldEventLoop();
      }
      return { bytes: builder.finish(), mediaType: "application/pdf", replacements };
    } finally {
      await workers?.close();
      await pdf.close();
    }
  },
  // A box stays on its page for as long as the document has that page.
  reanchor: async (file, items) => {
    const pdf = await openPdf(file.bytes);
    try {
      const anchors = new Map<string, ItemTarget>();
      for (const item of items) {
        if (item.target.type === "region" && item.target.page < pdf.pageCount) {
          anchors.set(item.id, item.target);
        }
      }
      return anchors;
    } finally {
      await pdf.close();
    }
  },
};
