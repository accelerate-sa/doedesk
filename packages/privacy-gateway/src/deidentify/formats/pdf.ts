import { ProviderError, type ProviderProblemKind } from "../../providers/types.ts";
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
import { type OpenedPdf, openPdf, PagePdfBuilder } from "../pdfPages.ts";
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

/** Larger PDFs are read page by page: reading services cap the size of one request. */
export const MAX_DIRECT_PDF_BYTES = 20 * 1024 * 1024;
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

/** Readers that answered a PDF without word positions: asked page by page from then on. */
const readersWithoutPdfLayout = new WeakSet<object>();

/**
 * A service that is down or refuses the key would refuse every page too, so the document fails
 * closed on one request. Anything else (a file it does not take, an answer that does not fit)
 * is tried again page by page.
 */
const isOutage = (cause: unknown): boolean => {
  if (cause instanceof LayoutUnusableError) return false;
  if (cause instanceof ProviderError) return OUTAGES.has(cause.kind);
  if (!(cause instanceof Error)) return true;
  // fetch rejects with a TypeError when the service cannot be reached.
  return cause instanceof TypeError || cause.name === "TimeoutError" || cause.name === "AbortError";
};

type PdfRead =
  | {
      readonly kind: "direct";
      readonly text: string;
      readonly pages: ReadonlyArray<LayoutPage>;
      readonly handwritten: OcrLayout["handwritten"];
    }
  | { readonly kind: "pages" }
  | { readonly kind: "failed"; readonly reason: string };

/**
 * The whole PDF in one request, with where each word stands on each page. Positions are checked
 * against the pages as drawn here; a layout that does not fit them is not used.
 */
const readPdfDirectly = async (
  bytes: Buffer,
  pdf: OpenedPdf,
  context: DeidentifyContext,
): Promise<PdfRead> => {
  const reader = context.reader;
  if (
    reader === undefined ||
    readersWithoutPdfLayout.has(reader) ||
    bytes.length > MAX_DIRECT_PDF_BYTES
  ) {
    return { kind: "pages" };
  }
  try {
    const answer = await reader.readLayout(bytes, "application/pdf");
    if (typeof answer.text !== "string") {
      throw new LayoutUnusableError("The reading service gave no text.");
    }
    if (answer.layout === undefined || answer.layout === null) {
      readersWithoutPdfLayout.add(reader);
      throw new LayoutUnusableError("The reading service gave no word positions for the PDF.");
    }
    const layout = parseLayout(answer.text, answer.layout, { allowedUnits: PDF_UNITS });
    if (layout.pages.length !== pdf.pageCount) {
      throw new LayoutUnusableError("The reading service did not return every page of the PDF.");
    }
    const byNumber = new Map(layout.pages.map((page) => [page.page, page] as const));
    const pages: Array<LayoutPage> = [];
    for (let index = 0; index < pdf.pageCount; index += 1) {
      const page = byNumber.get(index + 1);
      if (page === undefined) {
        throw new LayoutUnusableError("The reading service skipped a page of the PDF.");
      }
      const size = await pdf.pageSize(index);
      const read = page.width / page.height;
      const drawn = size.width / size.height;
      if (Math.abs(read - drawn) / Math.max(read, drawn) > MAX_ASPECT_DRIFT) {
        throw new LayoutUnusableError("The reading service measured a different page shape.");
      }
      pages.push(page);
    }
    return { kind: "direct", text: answer.text, pages, handwritten: layout.handwritten };
  } catch (cause) {
    if (!isOutage(cause)) return { kind: "pages" };
    const said = cause instanceof Error ? cause.message : "";
    return {
      kind: "failed",
      reason: said.length > 0 && said.length < 300 ? said : "The PDF could not be read.",
    };
  }
};

/**
 * PDFs: sent whole to the reading service so native text and scans are read in one call, while
 * each page is still rendered locally for QR/barcode scanning, review previews, and rebuilding a
 * scrubbed PDF of painted pages.
 */
export const pdfHandler: FormatHandler = {
  family: "pdf",
  extensions: [".pdf"],
  revision: 2,
  detect: async (file, context, mode) => {
    const pdf = await openPdf(file.bytes, context.pdf);
    try {
      const warnings = new Set<string>();
      const direct = await readPdfDirectly(file.bytes, pdf, context);
      const analyse = async (page: number, known: ReadonlyArray<KnownValue>) => {
        const { raster } = await pdf.renderPage(page);
        if (direct.kind === "direct") {
          const prepared = pageWordsOf(direct.pages[page] as LayoutPage, direct.handwritten, {
            width: raster.width,
            height: raster.height,
          });
          return analysePreparedPicture(
            raster,
            { page: prepared, text: direct.text },
            context,
            known,
          );
        }
        if (direct.kind === "failed") {
          return unreadRasterAnalysis(raster, `unread-picture: ${direct.reason}`, context);
        }
        return analysePicture(await encodeRasterAs(raster, "png"), context, known);
      };
      // One page at a time: a long document is never held in memory as pictures all at once.
      const pages: Array<PictureAnalysis> = [];
      const values: Array<KnownValue> = [];
      for (let page = 0; page < pdf.pageCount; page += 1) {
        const analysis = await analyse(page, values);
        pages.push(analysis);
        values.push(...valuesIn(analysis));
      }
      // A name found on a later page is marked on the earlier ones too. The reader is not asked
      // again: only what is marked on the page it already read changes.
      for (let page = 0; page < pages.length; page += 1) {
        if (stillShows(pages[page] as PictureAnalysis, values)) {
          pages[page] = await analyse(page, values);
        }
      }
      const items = pages.flatMap((analysis, page) => {
        for (const warning of analysis.warnings) warnings.add(warning);
        return analysis.findings.map((finding) =>
          pictureItem(finding, { type: "region", page, polygon: finding.polygon }, mode),
        );
      });
      return { items, warnings: [...warnings] };
    } finally {
      await pdf.close();
    }
  },
  apply: async (file, items, context) => {
    const pdf = await openPdf(file.bytes, context.pdf);
    try {
      const replacements = new Map<string, string>();
      const builder = new PagePdfBuilder();
      for (let page = 0; page < pdf.pageCount; page += 1) {
        const rendered = await pdf.renderPage(page);
        const boxes = items.flatMap((item) => {
          const polygon = regionOf(item, page);
          return polygon === undefined ? [] : [{ ...item, polygon }];
        });
        await builder.addPage(
          paintItems(rendered.raster, boxes, context, replacements),
          rendered.widthPoints,
          rendered.heightPoints,
        );
      }
      return { bytes: builder.finish(), mediaType: "application/pdf", replacements };
    } finally {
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
