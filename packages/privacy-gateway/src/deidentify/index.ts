import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { isProfileKind } from "../placeholders.ts";
import type { DeidentificationAction, DeidentificationMode } from "../pseudonymizer.ts";
import { docxHandler } from "./formats/docx.ts";
import { imageHandler } from "./formats/image.ts";
import { pdfHandler } from "./formats/pdf.ts";
import { isUnreadPicture } from "./formats/pictures.ts";
import { pptxHandler } from "./formats/pptx.ts";
import {
  asListed,
  type DeidentifyContext,
  extensionOf,
  type FormatHandler,
  isNeverHidden,
  type SourceFile,
} from "./formats/shared.ts";
import { csvHandler, xlsxHandler } from "./formats/spreadsheet.ts";
import { textHandler } from "./formats/text.ts";
import {
  type DeidentificationLayer,
  hashOfFile,
  type LayerItem,
  reconcileLayerOnFileChange,
  refreshLayerItems,
  withValues,
} from "./layer.ts";
import { normalizeForVault } from "../vault.ts";

/**
 * De-identification of files, in two steps a person stands between: `deidentifyFile` returns a
 * layer of what was found, `applyLayer` and `exportDeidentified` write a copy with it carried
 * out. Only applying makes a stand-in, and only for a masked item: redaction leaves no trace.
 */

/** Every format that can be de-identified. Legacy .doc is not one: it has to be saved as .docx. */
const HANDLERS: ReadonlyArray<FormatHandler> = [
  textHandler,
  imageHandler,
  pdfHandler,
  csvHandler,
  xlsxHandler,
  docxHandler,
  pptxHandler,
];

export const SUPPORTED_EXTENSIONS: ReadonlyArray<string> = HANDLERS.flatMap(
  (handler) => handler.extensions,
);

/** The file's format is not one that can be de-identified. */
export class UnsupportedFormatError extends Error {
  override readonly name = "UnsupportedFormatError";
}

/** The file is not the one the layer was made from: it was edited since. */
export class StaleLayerError extends Error {
  override readonly name = "StaleLayerError";
}

/** The handler for a file, by its name. Undefined for a format that is not supported. */
export const formatOf = (path: string): FormatHandler | undefined => {
  const extension = extensionOf(path);
  return HANDLERS.find((handler) => handler.extensions.includes(extension));
};

const handlerFor = (path: string): FormatHandler => {
  const handler = formatOf(path);
  if (handler !== undefined) return handler;
  const extension = extensionOf(path);
  throw new UnsupportedFormatError(
    extension === ".doc"
      ? "Word 97-2003 files (.doc) cannot be de-identified. Save the file as .docx first."
      : `Files of type ${extension === "" ? "this kind" : extension} cannot be de-identified.`,
  );
};

/**
 * True when the layer was made by the way its kind of file is read today. One that was not
 * counts into text that reads differently now: it is never applied, only brought up to date by
 * `deidentifyFile`.
 */
export const isLayerReadAsNow = (layer: DeidentificationLayer): boolean =>
  (layer.scan ?? 1) === (formatOf(layer.filePath)?.revision ?? 1);

export interface DeidentifyFileOptions {
  /** The project the file belongs to: with its path, what the layer is kept under. */
  readonly projectId: string;
  /** What is done with what is found, unless an item says otherwise. `mask` unless said. */
  readonly defaultMode?: DeidentificationMode | undefined;
  /** The layer the file already has. It is brought up to the file as it is now. */
  readonly existing?: DeidentificationLayer | undefined;
  /** Forces re-running detection on the same file bytes (e.g. after toggling per-file options). */
  readonly refresh?: boolean | undefined;
}

/**
 * The person's lists and image-graphics policy as a stamp: the vault's own count of their
 * changes, the words that are never hidden in this file's folder, and whether non-text unread
 * marks are covered. Changing baseline detection also invalidates older reviews and copies.
 */
export const rulesStamp = (context: DeidentifyContext): string | undefined => {
  const words = (context.neverMask ?? []).map(normalizeForVault).toSorted();
  const revision = context.pseudonymizer.vault.rulesRevision;
  const coverInk = context.policy?.coverUnreadInk === true;
  const profile = context.pseudonymizer.protectionStamp;
  const base =
    revision === 0 && words.length === 0
      ? "0"
      : `${revision}:${hashOfFile(Buffer.from(words.join("\n"), "utf8")).slice(0, 16)}`;
  return protectionPrefix(profile) + base + (coverInk ? ":ink" : "");
};

// A new detector generation can change the boundaries of an approved mask. List edits
// within the same generation and profile are already the person's own decisions.
const protectionPrefix = (stamp: string | undefined) => "v5.1:" + (stamp ?? "") + ":";

export const isProtectionCurrent = (
  layer: DeidentificationLayer,
  stamp: string | undefined,
): boolean => layer.rules?.startsWith(protectionPrefix(stamp)) === true;

/**
 * What was found, as the person's lists decide it: a value they said is never hidden is kept
 * and says so, and a value they asked to be hidden everywhere says that it is theirs.
 */
export const withRules = (
  items: ReadonlyArray<LayerItem>,
  context: DeidentifyContext,
): ReadonlyArray<LayerItem> => {
  const { vault } = context.pseudonymizer;
  const pinned = (words: string) => asListed(words).some((spelling) => vault.isPinned(spelling));
  // What the person asked for in any case is one value in every case.
  return withValues(items, pinned).map((item): LayerItem => {
    if (item.source !== "auto" || item.preview === undefined) return item;
    if (isProfileKind(item.kind)) return { ...item, rule: "hide" };
    if (isNeverHidden(context, item.preview)) return { ...item, action: "keep", rule: "keep" };
    return pinned(item.preview) ? { ...item, rule: "hide" } : item;
  });
};

/**
 * Finds what is in a file and returns its layer. A layer from before is given back as it is
 * unless the file changed, its kind is read in a newer way, or the person's lists changed: then
 * the file is searched again and their choices kept. Nothing is written to the vault.
 */
export const deidentifyFile = async (
  file: SourceFile,
  context: DeidentifyContext,
  options: DeidentifyFileOptions,
): Promise<DeidentificationLayer> => {
  const handler = handlerFor(file.path);
  const fileHash = hashOfFile(file.bytes);
  const fileMtimeMs = file.mtimeMs ?? 0;
  const { existing } = options;
  const scan = handler.revision ?? 1;
  const reread = existing !== undefined && (existing.scan ?? 1) !== scan;
  const effectiveCoverInk =
    existing?.coverUnreadMarks !== undefined
      ? existing.coverUnreadMarks
      : context.policy?.coverUnreadInk === true;
  const effectiveContext: DeidentifyContext =
    effectiveCoverInk === (context.policy?.coverUnreadInk === true)
      ? context
      : { ...context, policy: { ...context.policy, coverUnreadInk: effectiveCoverInk } };
  const rules = rulesStamp(effectiveContext);
  if (existing !== undefined && existing.fileHash === fileHash && !reread) {
    const same = reconcileLayerOnFileChange(existing, { fileHash, fileMtimeMs, items: [] }).layer;
    if (same.rules === rules && options.refresh !== true) return same;
    const again = await handler.detect(file, effectiveContext, same.defaultMode);
    const recovered = same.warnings.length > 0 && again.warnings.length === 0;
    const sentAsWritten = (item: LayerItem) =>
      (recovered && isUnreadPicture(item)) ||
      (isProfileKind(item.kind) && !item.overridden) ||
      (item.preview !== undefined && isNeverHidden(effectiveContext, item.preview)) ||
      (!effectiveCoverInk && item.origin === "ink" && item.overridden !== true);
    return {
      ...refreshLayerItems(
        same,
        withRules(again.items, effectiveContext),
        again.warnings,
        sentAsWritten,
      ),
      reviewState:
        same.reviewState === "reviewed" &&
        (recovered || !isProtectionCurrent(same, effectiveContext.pseudonymizer.protectionStamp))
          ? "stale"
          : same.reviewState,
      rules,
    };
  }
  const defaultMode = options.defaultMode ?? existing?.defaultMode ?? "mask";
  const detection = await handler.detect(file, effectiveContext, defaultMode);
  const items = withRules(detection.items, effectiveContext);
  if (existing === undefined) {
    return {
      version: 1,
      projectId: options.projectId,
      filePath: file.path,
      family: handler.family,
      fileHash,
      fileMtimeMs,
      ...(scan === 1 ? {} : { scan }),
      defaultMode,
      reviewState: "unreviewed",
      items,
      warnings: detection.warnings,
      ...(rules === undefined ? {} : { rules }),
      updatedAt: new Date().toISOString(),
    };
  }
  const anchors = await handler.reanchor(
    file,
    existing.items.filter((item) => item.source === "manual"),
  );
  const reconciled = reconcileLayerOnFileChange(existing, {
    fileHash,
    fileMtimeMs,
    items,
    warnings: detection.warnings,
    ...(reread ? { scan } : {}),
    reanchor: (item) => anchors.get(item.id),
  }).layer;
  return { ...reconciled, rules };
};

export interface AppliedLayer {
  /** The de-identified copy, in the format the file has. */
  readonly bytes: Buffer;
  readonly mediaType: string;
  /** The layer with what was written for each item. */
  readonly layer: DeidentificationLayer;
  /** How many items were masked, redacted and kept. */
  readonly counts: Readonly<Record<DeidentificationAction, number>>;
}

/**
 * Carries a layer out on its file and returns the copy. Refuses a file that is not the one the
 * layer was made from. A masked item's value goes to the vault here; a redacted item's goes
 * nowhere.
 */
export const applyLayer = async (
  file: SourceFile,
  layer: DeidentificationLayer,
  context: DeidentifyContext,
): Promise<AppliedLayer> => {
  const handler = handlerFor(file.path);
  if (hashOfFile(file.bytes) !== layer.fileHash || (layer.scan ?? 1) !== (handler.revision ?? 1)) {
    throw new StaleLayerError(
      "The file was changed after it was checked. Check it again before making a copy.",
    );
  }
  const applied = await handler.apply(file, layer.items, context);
  const counts = { mask: 0, redact: 0, keep: 0 };
  const items = layer.items.map((item): LayerItem => {
    counts[item.action] += 1;
    const replacement = applied.replacements.get(item.id);
    return replacement === undefined
      ? { ...item, replacement: undefined }
      : { ...item, replacement };
  });
  return {
    bytes: applied.bytes,
    mediaType: applied.mediaType,
    layer: { ...layer, items, updatedAt: new Date().toISOString() },
    counts,
  };
};

export interface ExportedFile extends AppliedLayer {
  /** A name for the copy: the file's own with `.deidentified` before its type. */
  readonly fileName: string;
  /** Where the copy was written, when a place was given. */
  readonly path?: string | undefined;
}

/**
 * Applies a layer and names the copy. Given `outputPath`, the copy is written there, readable
 * by this user alone; it never replaces the file it was made from.
 */
export const exportDeidentified = async (
  file: SourceFile,
  layer: DeidentificationLayer,
  context: DeidentifyContext,
  options: { readonly outputPath?: string | undefined } = {},
): Promise<ExportedFile> => {
  const applied = await applyLayer(file, layer, context);
  const extension = NodePath.extname(file.path);
  const fileName = `${NodePath.basename(file.path, extension)}.deidentified${extension}`;
  const { outputPath } = options;
  if (outputPath === undefined) return { ...applied, fileName };
  if (NodePath.resolve(outputPath) === NodePath.resolve(file.path)) {
    throw new RangeError("A de-identified copy cannot be written over the file it was made from.");
  }
  NodeFS.mkdirSync(NodePath.dirname(outputPath), { recursive: true });
  NodeFS.writeFileSync(outputPath, applied.bytes, { mode: 0o600 });
  return { ...applied, fileName, path: outputPath };
};

export {
  addLayerItem,
  boxRegion,
  columnTarget,
  hashOfFile,
  layerKey,
  LayerStore,
  manualItem,
  rangeTarget,
  reconcileLayerOnFileChange,
  removeLayerItem,
  rowTarget,
  setDefaultMode,
  setItemAction,
  setReviewState,
  setValueAction,
  valueOfItem,
  withValues,
} from "./layer.ts";
export type {
  CellsTarget,
  DeidentificationLayer,
  FileSnapshot,
  FormatFamily,
  ItemTarget,
  LayerItem,
  MediaTarget,
  NormalizedPoint,
  Reconciled,
  RegionTarget,
  ReviewState,
  TextTarget,
  XmlTarget,
} from "./layer.ts";
export type {
  DeidentifyContext,
  FormatHandler,
  OcrFailureEvent,
  SourceFile,
} from "./formats/shared.ts";
export {
  mergePdfChunkLayouts,
  PDF_CHUNK_CONCURRENCY,
  PDF_CHUNK_MAX_BYTES,
  PDF_CHUNK_MAX_PAGES,
  splitPdfForOcr,
} from "./pdfChunks.ts";
export type { ChunkLayoutInput, PdfChunk, SplitPdfOptions } from "./pdfChunks.ts";
export { UnreadableDocumentError } from "./formats/shared.ts";
export {
  CSV_SHEET,
  readSpreadsheet,
  readSpreadsheetCharts,
  readSpreadsheetLooks,
} from "./formats/spreadsheet.ts";
export type { PartRole } from "./formats/officeParts.ts";
export type { SheetModel } from "./formats/spreadsheet.ts";
export type { SheetCellStyle, SheetLook } from "./formats/spreadsheetLook.ts";
export type {
  OfficeBlock,
  OfficeChart,
  OfficeLayout,
  OfficeLayoutPiece,
  OfficeLayoutWant,
  OfficeOutline,
  OfficePage,
  OfficeParagraph,
  OfficeShape,
  OfficeSlide,
  OfficeTable,
} from "./formats/officeLayout.ts";
export { openPdf, PagePdfBuilder, UnreadablePdfError } from "./pdfPages.ts";
export {
  previewContextOf,
  openOfficeLayout,
  previewPageSizes,
  previewPicture,
  PreviewPlaceError,
  readOfficeDocument,
  readOfficeTexts,
} from "./preview.ts";
export type { OfficeDocumentModel, PreviewPicture, PreviewPlace } from "./preview.ts";
export type { OpenedPdf, PdfRenderOptions, RenderedPage } from "./pdfPages.ts";
