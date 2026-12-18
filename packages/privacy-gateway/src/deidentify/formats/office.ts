import { encodeRasterAs, sniffImageFormat } from "../../redaction/raster.ts";
import type { FormatFamily, ItemTarget, LayerItem } from "../layer.ts";
import { type PackageKind, PackageTexts, type PartText } from "./officeParts.ts";
import {
  openPackage,
  partsMatching,
  rewriteTextPart,
  scrubLinks,
  scrubProperties,
  type TextGrammar,
  writePackage,
} from "./ooxml.ts";
import { analysePicture, paintable, paintItems, pictureItem } from "./pictures.ts";
import {
  type DeidentifyContext,
  findInTexts,
  type FormatHandler,
  foundItem,
  nearestOccurrence,
  spanEdits,
} from "./shared.ts";

/**
 * Word and PowerPoint files. Their text is read from the XML it is stored in, which holds it in
 * the order it is read, Arabic included; their pictures are read, searched and painted like any
 * other picture. The copy is the same package with the text and pictures replaced in place.
 */

export interface OfficeFormat {
  readonly family: FormatFamily;
  readonly extension: string;
  readonly mediaType: string;
  /** For a person, in an error: "Word document". */
  readonly name: string;
  /** The parts a page or a slide is laid out from, and how their text is read. */
  readonly textParts: RegExp;
  readonly grammar: TextGrammar;
  /** Every part that holds text, those included. */
  readonly parts: PackageKind;
  /** The pictures embedded in the file. */
  readonly media: RegExp;
}

/**
 * How many times the way Office files are read has changed. A layer made by an earlier reading
 * counts into text that is read differently now, and never saw the parts read since: the file
 * is searched again and the layer brought up to it.
 */
export const OFFICE_SCAN_REVISION = 4;

type Spanned = LayerItem & { readonly span: { readonly start: number; readonly end: number } };

/** The values a file's parts hold whole, each with its kind: who wrote it, for which company. */
export const namedInParts = (
  parts: ReadonlyArray<PartText>,
): ReadonlyArray<{ readonly surface: string; readonly kind: LayerItem["kind"] }> =>
  parts.flatMap((part) =>
    part.runs.flatMap((run) =>
      run.whole === undefined || run.text.trim() === ""
        ? []
        : [{ surface: run.text.trim(), kind: run.whole as LayerItem["kind"] }],
    ),
  );

/** The automatic items of a file's text parts: what a detector finds, and what is a value whole. */
export const detectInParts = (
  parts: ReadonlyArray<PartText>,
  found: ReadonlyArray<ReadonlyArray<{ start: number; end: number; kind: LayerItem["kind"] }>>,
  mode: LayerItem["action"] & ("mask" | "redact"),
): ReadonlyArray<LayerItem> => {
  const items: Array<LayerItem> = [];
  /** Values that are listed where they are shown: their second copies are not listed again. */
  const shown = new Set<string>();
  const wholes = new Set<string>();
  const drafts: Array<{ part: PartText; start: number; end: number; kind: LayerItem["kind"] }> = [];
  parts.forEach((part, index) => {
    const whole = part.runs.filter((run) => run.whole !== undefined);
    for (const run of whole) {
      const value = run.text.trim();
      const key = `${run.whole}\u0000${value}`;
      // The name on every comment and every tracked change is one name: it is listed once.
      if (value === "" || wholes.has(key)) continue;
      wholes.add(key);
      const start = run.at + run.text.indexOf(value);
      drafts.push({ part, start, end: start + value.length, kind: run.whole as LayerItem["kind"] });
    }
    for (const span of found[index] ?? []) {
      const inside = whole.some(
        (run) => span.start < run.at + run.text.length && span.end > run.at,
      );
      if (!inside) drafts.push({ part, start: span.start, end: span.end, kind: span.kind });
    }
  });
  for (const draft of drafts) {
    if (!draft.part.echo) shown.add(draft.part.text.slice(draft.start, draft.end));
  }
  const listed = new Set<string>();
  for (const { part, start, end, kind } of drafts) {
    const preview = part.text.slice(start, end);
    if (part.echo && shown.has(preview)) continue;
    if (part.once) {
      const key = `${part.name}\u0000${preview}`;
      if (listed.has(key)) continue;
      listed.add(key);
    }
    items.push(foundItem({ type: "xml", part: part.name, start, end }, kind, preview, mode));
  }
  return items;
};

const occurrences = (text: string, words: string): ReadonlyArray<number> => {
  const places: Array<number> = [];
  for (let at = text.indexOf(words); at !== -1; at = text.indexOf(words, at + words.length)) {
    places.push(at);
  }
  return places;
};

/**
 * Carries the items out on every text part. An item names one place; a value that is hidden
 * there is also hidden in the second copies the file keeps of it, and wherever it stands whole
 * as the name of who wrote the file.
 */
export const applyToParts = (
  texts: PackageTexts,
  items: ReadonlyArray<LayerItem>,
  context: DeidentifyContext,
  replacements: Map<string, string>,
): void => {
  const hidden = new Map<string, LayerItem>();
  for (const item of items) {
    const words = item.target.type === "xml" || item.target.type === "cells";
    if (!words || item.action === "keep") continue;
    const value = item.preview ?? "";
    if (value.trim() !== "" && (!hidden.has(value) || item.action === "redact"))
      hidden.set(value, item);
  }
  for (const part of texts.parts) {
    const here: Array<Spanned> = items.flatMap((item) =>
      item.target.type === "xml" && item.target.part === part.name
        ? [{ ...item, span: { start: item.target.start, end: item.target.end } }]
        : [],
    );
    for (const run of part.runs) {
      const value = run.text.trim();
      const item = run.whole === undefined ? undefined : hidden.get(value);
      if (item === undefined) continue;
      const start = run.at + run.text.indexOf(value);
      here.push({ ...item, span: { start, end: start + value.length } });
    }
    if (part.echo || part.once) {
      for (const [value, item] of hidden) {
        for (const start of occurrences(part.text, value)) {
          here.push({ ...item, span: { start, end: start + value.length } });
        }
      }
    }
    if (here.length === 0) continue;
    const edits = spanEdits(part.text, here, context, replacements);
    if (edits.length > 0) texts.write(part.name, rewriteTextPart(part, edits));
  }
};

/** True when a layer decided what the file says of who wrote it: one from before did not. */
export const decidesProperties = (items: ReadonlyArray<LayerItem>): boolean =>
  items.some((item) => item.target.type === "xml" && item.target.part.startsWith("docProps/"));

/** Picture formats that can be opened and written back as the same kind of file. */
const WRITABLE = new Set(["png", "jpeg", "webp", "gif", "tiff"] as const);
type Writable = typeof WRITABLE extends ReadonlySet<infer Format> ? Format : never;

const writableFormat = (bytes: Buffer): Writable | undefined => {
  const format = sniffImageFormat(bytes);
  return format !== undefined && (WRITABLE as ReadonlySet<string>).has(format)
    ? (format as Writable)
    : undefined;
};

export const makeOfficeHandler = (format: OfficeFormat): FormatHandler => ({
  family: format.family,
  extensions: [format.extension],
  // Word and PowerPoint scan embedded pictures. Excel reports them as unscanned.
  revision: OFFICE_SCAN_REVISION + 1,
  detect: async (file, context, mode) => {
    const zip = await openPackage(file.bytes, format.name);
    const warnings = new Set<string>();
    const texts = await PackageTexts.open(zip, format.parts);
    const named = namedInParts(texts.parts);
    const found = await findInTexts(
      context,
      texts.parts.map((part) => part.text),
      named,
    );
    const items: Array<LayerItem> = [...detectInParts(texts.parts, found, mode)];
    // What the file's text holds is marked in its pictures too.
    const inText = [
      ...named,
      ...texts.parts.flatMap((part, index) =>
        (found[index] ?? []).map((span) => ({
          surface: part.text.slice(span.start, span.end),
          kind: span.kind,
        })),
      ),
    ];
    for (const name of texts.unread) warnings.add(`unscanned-parts: ${name}`);
    for (const name of partsMatching(zip, format.media)) {
      const bytes = await zip.file(name)?.async("nodebuffer");
      if (bytes === undefined) continue;
      // A drawing that is not pixels (EMF, WMF, SVG) cannot be read or painted here.
      if (writableFormat(bytes) === undefined) {
        warnings.add(`unscanned-media: ${name}`);
        continue;
      }
      const analysis = await analysePicture(bytes, context, inText);
      for (const finding of analysis.findings) {
        items.push(
          pictureItem(finding, { type: "media", part: name, polygon: finding.polygon }, mode),
        );
      }
      for (const warning of analysis.warnings) warnings.add(warning);
    }
    return { items, warnings: [...warnings] };
  },
  apply: async (file, items, context) => {
    const zip = await openPackage(file.bytes, format.name);
    const replacements = new Map<string, string>();
    const texts = await PackageTexts.open(zip, format.parts);
    applyToParts(texts, items, context, replacements);
    await texts.close();
    for (const name of partsMatching(zip, format.media)) {
      const boxes = items.flatMap((item) =>
        item.target.type === "media" && item.target.part === name && item.action !== "keep"
          ? [{ ...item, polygon: item.target.polygon }]
          : [],
      );
      const bytes = boxes.length === 0 ? undefined : await zip.file(name)?.async("nodebuffer");
      const written = bytes === undefined ? undefined : writableFormat(bytes);
      if (bytes === undefined || written === undefined) continue;
      const painted = paintItems(await paintable(bytes, context), boxes, context, replacements);
      zip.file(name, await encodeRasterAs(painted, written));
    }
    await scrubProperties(zip, decidesProperties(items));
    const previews = (hidden: boolean) =>
      items.flatMap((item) =>
        item.preview !== undefined && (item.action !== "keep") === hidden ? [item.preview] : [],
      );
    await scrubLinks(zip, previews(true), previews(false));
    return { bytes: await writePackage(zip), mediaType: format.mediaType, replacements };
  },
  reanchor: async (file, items) => {
    const zip = await openPackage(file.bytes, format.name);
    const texts = await PackageTexts.open(zip, format.parts);
    const anchors = new Map<string, ItemTarget>();
    for (const item of items) {
      const { target } = item;
      if (target.type === "media" && zip.file(target.part) !== null) anchors.set(item.id, target);
      if (target.type !== "xml") continue;
      const text = texts.part(target.part)?.text;
      if (text === undefined) continue;
      const found = nearestOccurrence(text, item.preview, target.start);
      if (found !== undefined) anchors.set(item.id, { type: "xml", part: target.part, ...found });
    }
    return anchors;
  },
});
