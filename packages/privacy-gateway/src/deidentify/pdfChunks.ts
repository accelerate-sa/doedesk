import { PDFDocument } from "pdf-lib";

import type { LayoutPage, OcrLayout } from "../redaction/layout.ts";

/**
 * Splits large PDFs into smaller native PDF chunks so every reading service (DoeDesk Cloud,
 * Azure Document Intelligence, Google Document AI) stays under per-request page and size limits
 * without ever converting PDFs to page PNGs.
 */

/** Fits Google Document AI's 15-page online limit and keeps each DoeDesk Cloud chunk fast. */
export const PDF_CHUNK_MAX_PAGES = 15;
/** Keeps raw uploads under 20 MB and base64-encoded uploads (~16 MB) comfortably under 20–28 MB. */
export const PDF_CHUNK_MAX_BYTES = 12 * 1024 * 1024;
/** Bounded parallel OCR chunks per PDF (leaves headroom under DoeDesk Cloud's upload concurrency). */
export const PDF_CHUNK_CONCURRENCY = 3;

export interface PdfChunk {
  /** 0-based page index in the original PDF where this chunk begins. */
  readonly startPage: number;
  readonly pageCount: number;
  readonly bytes: Buffer;
}

export interface SplitPdfOptions {
  readonly maxPages?: number | undefined;
  readonly maxBytes?: number | undefined;
}

/** Yields one turn to the Node event loop so large PDFs never starve chats or HTTP requests. */
export const yieldEventLoop = (): Promise<void> =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

const extractRange = async (
  source: PDFDocument,
  startPage: number,
  endPage: number,
): Promise<Buffer> => {
  // Creation and modification timestamps would turn identical page ranges into cache misses.
  const chunkDoc = await PDFDocument.create({ updateMetadata: false });
  const indices = Array.from({ length: endPage - startPage }, (_, offset) => startPage + offset);
  const copied = await chunkDoc.copyPages(source, indices);
  for (const page of copied) chunkDoc.addPage(page);
  const saved = await chunkDoc.save({ useObjectStreams: true });
  await yieldEventLoop();
  return Buffer.from(saved);
};

const collectChunks = async (
  source: PDFDocument,
  startPage: number,
  endPage: number,
  maxBytes: number,
  out: Array<PdfChunk>,
): Promise<void> => {
  const bytes = await extractRange(source, startPage, endPage);
  const pageCount = endPage - startPage;
  if (bytes.length > maxBytes && pageCount > 1) {
    const mid = startPage + Math.ceil(pageCount / 2);
    await collectChunks(source, startPage, mid, maxBytes, out);
    await collectChunks(source, mid, endPage, maxBytes, out);
    return;
  }
  out.push({ startPage, pageCount, bytes });
};

/**
 * Returns native PDF chunks covering `[0, pageCount)` in order. Small PDFs (at most `maxPages`
 * and `maxBytes`) are returned untouched as a single chunk with zero repacking overhead.
 */
export const splitPdfForOcr = async (
  bytes: Buffer,
  pageCount: number,
  options: SplitPdfOptions = {},
): Promise<ReadonlyArray<PdfChunk>> => {
  const maxPages = Math.max(1, options.maxPages ?? PDF_CHUNK_MAX_PAGES);
  const maxBytes = Math.max(1, options.maxBytes ?? PDF_CHUNK_MAX_BYTES);
  if (pageCount <= 0) return [];
  if (pageCount <= maxPages && bytes.length <= maxBytes) {
    return [{ startPage: 0, pageCount, bytes }];
  }
  const source = await PDFDocument.load(bytes, {
    ignoreEncryption: true,
    updateMetadata: false,
  });
  if (source.getPageCount() !== pageCount) {
    throw new Error(
      `PDF page count mismatch while splitting (${source.getPageCount()} vs ${pageCount}).`,
    );
  }
  const chunks: Array<PdfChunk> = [];
  for (let start = 0; start < pageCount; start += maxPages) {
    const end = Math.min(start + maxPages, pageCount);
    await collectChunks(source, start, end, maxBytes, chunks);
  }
  return chunks;
};

export interface ChunkLayoutInput {
  readonly startPage: number;
  readonly text: string;
  readonly pages: ReadonlyArray<LayoutPage>;
  readonly handwritten: OcrLayout["handwritten"];
}

/**
 * Stitches per-chunk OCR layouts back into a single globally-numbered text and layout map.
 * Word, line, and handwritten UTF-16 offsets are shifted to match the combined text.
 */
export const mergePdfChunkLayouts = (
  chunks: ReadonlyArray<ChunkLayoutInput>,
): {
  readonly text: string;
  readonly pagesByIndex: ReadonlyMap<number, LayoutPage>;
  readonly handwritten: OcrLayout["handwritten"];
} => {
  const ordered = [...chunks].toSorted((left, right) => left.startPage - right.startPage);
  let text = "";
  const pagesByIndex = new Map<number, LayoutPage>();
  const handwritten: Array<OcrLayout["handwritten"][number]> = [];

  for (const chunk of ordered) {
    if (text.length > 0 && chunk.text.length > 0) text += "\n";
    const offset = text.length;
    text += chunk.text;
    chunk.pages.forEach((page, localIndex) => {
      const globalIndex = chunk.startPage + localIndex;
      pagesByIndex.set(globalIndex, {
        ...page,
        page: globalIndex + 1,
        words: page.words.map((word) => ({ ...word, offset: word.offset + offset })),
        lines: page.lines.map((line) => ({ ...line, offset: line.offset + offset })),
      });
    });
    for (const span of chunk.handwritten) {
      handwritten.push({ ...span, offset: span.offset + offset });
    }
  }

  return { text, pagesByIndex, handwritten };
};
