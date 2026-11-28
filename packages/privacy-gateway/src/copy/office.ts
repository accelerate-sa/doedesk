import type JSZip from "jszip";

import { readSpreadsheet } from "../deidentify/formats/spreadsheet.ts";
import { extensionOf } from "../deidentify/formats/shared.ts";
import { readOfficeTexts } from "../deidentify/preview.ts";
import { REDACTED_LABEL } from "../pseudonymizer.ts";
import type { Vault } from "../vault.ts";
import { isOfficePackage } from "./copy.ts";
import { holdsStandIn } from "./merge.ts";
import {
  type BlockKind,
  type BlockMerge,
  type BlockMergeOptions,
  mergeBlocks,
  mergeStrings,
  stringsOf,
} from "./officeBlocks.ts";

/**
 * Office files on their way back. An edited one is put together from the person's file, the copy
 * as handed over and the copy as the agent left it. What the agent did not change is the
 * person's own, byte for byte: a part, and inside a part a paragraph or a cell (`officeBlocks`).
 * What it changed is taken only where the copy had lost nothing but stand-ins.
 */

let library: Promise<typeof JSZip> | undefined;
const loadZipLibrary = (): Promise<typeof JSZip> => {
  library ??= import("jszip").then((module) => module.default);
  return library;
};

const XML_PART = /\.(?:xml|rels|vml)$/iu;

const escapeXml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");

/** The text of a part as it reads, with its markup taken out: where a split stand-in shows. */
const readText = (xml: string): string => xml.replace(/<[^>]*>/gu, "");

const unmaskXml = (xml: string, vault: Vault): string =>
  vault.unmask(xml, false, false, undefined, (_token, value) => escapeXml(value));

/**
 * The package with every stand-in in its XML parts turned back. Undefined when it cannot be
 * opened, or when a stand-in is left that the vault does not know or that the markup splits in
 * two: such a file is held, not written half restored.
 */
export const restoreOfficePackage = async (
  bytes: Buffer,
  vault: Vault,
): Promise<Buffer | undefined> => {
  try {
    const zip = await (await loadZipLibrary()).loadAsync(bytes);
    for (const [name, part] of Object.entries(zip.files)) {
      if (part.dir || !XML_PART.test(name)) continue;
      const xml = await part.async("string");
      const restored = unmaskXml(xml, vault);
      if (holdsStandIn(readText(restored))) return undefined;
      if (restored !== xml) zip.file(name, restored);
    }
    return await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  } catch {
    return undefined;
  }
};

export type OfficeMergeRefusal =
  /** The agent changed a picture the copy had painted over: what was under the paint is gone. */
  | "coveredPicture"
  /** The agent changed a part of the file that had values removed from it, not replaced. */
  | "removedValues"
  /** The agent wrote the mark of a removed value where the copy had none. */
  | "movedRedaction"
  /** A stand-in is left that the vault does not know, or that the markup splits in two. */
  | "standInLeft"
  /** One of the three files cannot be opened as an Office file. */
  | "notFollowed";

export type OfficeMerge =
  /** `unchanged`: the agent's file holds what the copy held, written another way. */
  | { readonly ok: true; readonly bytes: Buffer; readonly unchanged: boolean }
  | {
      readonly ok: false;
      readonly reason: OfficeMergeRefusal;
      /** The person's own text at the place that could not be carried: a paragraph, a cell. */
      readonly where?: string;
    };

/** How far a file inside a file inside a file is followed. */
const DEPTH = 3;

const refuse = (reason: OfficeMergeRefusal): OfficeMerge => ({ ok: false, reason });

const normal = (text: string): string => text.replace(/\s+/gu, " ").trim().toLowerCase();

/** A workbook's cells point into its table of strings: its sheets and that table go together. */
const WORKBOOK_GROUP = /^xl\/(?:worksheets\/.+|sharedStrings\.xml)$/u;
const STRINGS = "xl/sharedStrings.xml";
const SHEET = /^xl\/worksheets\/[^/]+\.xml$/u;

/** The parts that are merged block by block, and what a block of each is. */
const BLOCKS: ReadonlyArray<readonly [RegExp, BlockKind]> = [
  [/^word\/(?:document|header\d*|footer\d*|footnotes|endnotes|comments)\.xml$/u, "word"],
  [/^ppt\/(?:slides|notesSlides|slideLayouts|slideMasters)\/[^/]+\.xml$/u, "slide"],
];
const blockKindOf = (name: string): BlockKind | undefined =>
  BLOCKS.find(([pattern]) => pattern.test(name))?.[1];

/** The order formulas were worked out in. Excel writes it again, and refuses one that is wrong. */
const CALC_CHAIN = "xl/calcChain.xml";
const CALC_CHAIN_REFERENCES: ReadonlyArray<readonly [string, RegExp]> = [
  ["[Content_Types].xml", /<Override\b[^>]*calcChain\.xml[^>]*>/gu],
  ["xl/_rels/workbook.xml.rels", /<Relationship\b[^>]*calcChain\.xml[^>]*>/gu],
];

interface Texts {
  /** Each part's text as the product reads it, by the part's name. */
  readonly parts: ReadonlyMap<string, string>;
  /** A workbook's cells, sheet by sheet in the workbook's order. */
  readonly cells: string;
}

const textsOf = async (path: string, bytes: Buffer): Promise<Texts> => {
  const parts = new Map(
    (await readOfficeTexts({ path, bytes })).map((part) => [part.name, part.text] as const),
  );
  const cells =
    extensionOf(path) === ".xlsx"
      ? (await readSpreadsheet({ path, bytes }))
          .map((sheet) =>
            sheet.rows.map((row) => `${row.index}\t${row.cells.join("\t")}`).join("\n"),
          )
          .join("\n\f\n")
      : "";
  return { parts, cells };
};

/**
 * The person's file with the agent's edit in it. `real` is the file as the copy was made from
 * it, `baseline` that copy as the agent was handed it, `edited` the copy as the agent left it.
 */
export const mergeOfficeEdit = async (input: {
  /** The file's name: it says which kind of file this is. */
  readonly path: string;
  readonly real: Buffer;
  readonly baseline: Buffer;
  readonly edited: Buffer;
  readonly vault: Vault;
  /** False in a redacted chat: a stand-in there is one the agent made up, and stays as written. */
  readonly restoreStandIns: boolean;
  readonly depth?: number;
}): Promise<OfficeMerge> => {
  const { vault } = input;
  const depth = input.depth ?? 1;
  const zipLibrary = await loadZipLibrary();
  const open = (bytes: Buffer) => zipLibrary.loadAsync(bytes).catch(() => undefined);
  const [real, baseline, edited] = await Promise.all([
    open(input.real),
    open(input.baseline),
    open(input.edited),
  ]);
  if (real === undefined || baseline === undefined || edited === undefined) {
    return refuse("notFollowed");
  }
  if (edited.file("[Content_Types].xml") === null) return refuse("notFollowed");
  const bytesOf = async (zip: JSZip, name: string): Promise<Buffer | undefined> => {
    const part = zip.file(name);
    return part === null ? undefined : part.async("nodebuffer");
  };
  const namesOf = (zip: JSZip): ReadonlyArray<string> =>
    Object.keys(zip.files).filter((name) => zip.files[name]?.dir !== true);

  const names = namesOf(edited);
  const parts = new Map<
    string,
    { readonly edited: Buffer; readonly baseline?: Buffer; readonly real?: Buffer }
  >();
  for (const name of names) {
    const [ofEdited, ofBaseline, ofReal] = await Promise.all([
      bytesOf(edited, name),
      bytesOf(baseline, name),
      bytesOf(real, name),
    ]);
    if (ofEdited === undefined) continue;
    parts.set(name, {
      edited: ofEdited,
      ...(ofBaseline === undefined ? {} : { baseline: ofBaseline }),
      ...(ofReal === undefined ? {} : { real: ofReal }),
    });
  }
  const changed = (name: string): boolean => {
    const part = parts.get(name);
    return part === undefined || part.baseline === undefined || !part.edited.equals(part.baseline);
  };
  const workbook = extensionOf(input.path) === ".xlsx";
  const inGroup = (name: string): boolean => workbook && WORKBOOK_GROUP.test(name);
  // A sheet the agent took out changes the workbook as much as one it wrote in.
  const groupChanged =
    workbook &&
    (names.some((name) => inGroup(name) && changed(name)) ||
      namesOf(baseline).some((name) => inGroup(name) && !parts.has(name)));

  let texts: { readonly real: Texts; readonly baseline: Texts } | undefined;
  /**
   * True when the copy of this part differed from the person's by stand-ins alone, so the
   * agent's version of it, with its stand-ins turned back, loses nothing the person had.
   */
  const restorable = async (name: string): Promise<boolean> => {
    const part = parts.get(name);
    if (part?.baseline === undefined || part.real === undefined) return true;
    if (part.baseline.equals(part.real)) return true;
    try {
      texts ??= {
        real: await textsOf(input.path, input.real),
        baseline: await textsOf(input.path, input.baseline),
      };
    } catch {
      return false;
    }
    const turnedBack = (text: string): string => normal(vault.unmask(text));
    if (inGroup(name)) {
      if (turnedBack(texts.baseline.cells) !== normal(texts.real.cells)) return false;
      // The table of strings holds the cells' text, blanked where a cell now holds its own.
      if (!name.startsWith("xl/worksheets/")) return true;
    }
    const ofReal = texts.real.parts.get(name);
    const ofBaseline = texts.baseline.parts.get(name);
    if (ofReal === undefined && ofBaseline === undefined) {
      // No text of its own. What lists the file's parts differs by the parts the copy left out
      // (a picture of the first page); anything else that differs had something taken from it.
      return inGroup(name) || name === "[Content_Types].xml" || name.endsWith(".rels");
    }
    return turnedBack(ofBaseline ?? "") === normal(ofReal ?? "");
  };

  const blockOptions: BlockMergeOptions = {
    restoreMarkup: (xml) => (input.restoreStandIns ? unmaskXml(xml, vault) : xml),
    restoreText: (text) => (input.restoreStandIns ? vault.unmask(text) : text),
    restoreStandIns: input.restoreStandIns,
  };
  const sidesOf = (name: string) => {
    const part = parts.get(name);
    return part?.baseline === undefined || part.real === undefined
      ? undefined
      : {
          real: part.real.toString("utf8"),
          baseline: part.baseline.toString("utf8"),
          edited: part.edited.toString("utf8"),
        };
  };
  /**
   * A changed workbook cell by cell: its sheets, and the table of strings their cells point
   * into. Undefined when that cannot be done for certain: the workbook is then judged whole.
   */
  const workbookByCell = (): ReadonlyMap<string, BlockMerge> | undefined => {
    const merged = new Map<string, BlockMerge>();
    const table = sidesOf(STRINGS);
    // A table on one side only, or under another name, is not one this follows.
    if (table === undefined && [real, baseline, edited].some((zip) => zip.file(STRINGS) !== null)) {
      return undefined;
    }
    if (table !== undefined) {
      const strings = mergeStrings(table, blockOptions);
      if (strings.ok === "unsure") return undefined;
      merged.set(STRINGS, strings);
    }
    const strings =
      table === undefined
        ? { real: [], baseline: [] }
        : { real: stringsOf(table.real), baseline: stringsOf(table.baseline) };
    for (const name of names) {
      const sides = SHEET.test(name) ? sidesOf(name) : undefined;
      if (sides === undefined) continue;
      const sheet = mergeBlocks("sheet", sides, { ...blockOptions, strings });
      if (sheet.ok === "unsure") return undefined;
      merged.set(name, sheet);
    }
    return merged;
  };
  const byCell = groupChanged ? workbookByCell() : undefined;

  // A part the agent took out is its change too.
  let touched = namesOf(baseline).some((name) => !parts.has(name));
  for (const name of names) {
    const part = parts.get(name);
    if (part === undefined) continue;
    const agents = changed(name) || (inGroup(name) && groupChanged && byCell === undefined);
    if (!agents) {
      if (part.real !== undefined && !part.real.equals(part.edited)) edited.file(name, part.real);
      continue;
    }
    const sides = blockKindOf(name) === undefined ? undefined : sidesOf(name);
    const blocks =
      byCell?.get(name) ??
      (sides === undefined
        ? undefined
        : mergeBlocks(blockKindOf(name) ?? "word", sides, blockOptions));
    if (blocks !== undefined && blocks.ok === false) {
      return {
        ok: false,
        reason: blocks.reason,
        ...(blocks.where === undefined ? {} : { where: blocks.where }),
      };
    }
    if (blocks !== undefined && blocks.ok === true) {
      touched ||= blocks.changed;
      if (blocks.xml !== part.edited.toString("utf8")) edited.file(name, blocks.xml);
      continue;
    }
    // Not followed block by block, or not for certain: the part is judged whole.
    touched = true;
    if (XML_PART.test(name)) {
      const xml = part.edited.toString("utf8");
      const faithful = await restorable(name);
      if (!faithful) return refuse("removedValues");
      if (xml.includes(REDACTED_LABEL)) return refuse("movedRedaction");
      const restored = input.restoreStandIns ? unmaskXml(xml, vault) : xml;
      if (input.restoreStandIns && holdsStandIn(readText(restored))) return refuse("standInLeft");
      if (restored !== xml) edited.file(name, restored);
      continue;
    }
    const inner = isOfficePackage(name);
    if (part.baseline === undefined || part.real === undefined) {
      // A part the agent added. A file inside the file has stand-ins of its own to turn back.
      if (inner && input.restoreStandIns) {
        const restored = await restoreOfficePackage(part.edited, vault);
        if (restored === undefined) return refuse("standInLeft");
        edited.file(name, restored);
      }
      continue;
    }
    if (part.baseline.equals(part.real)) continue;
    if (!inner || depth >= DEPTH) return refuse("coveredPicture");
    const merged = await mergeOfficeEdit({
      ...input,
      path: name,
      real: part.real,
      baseline: part.baseline,
      edited: part.edited,
      depth: depth + 1,
    });
    if (!merged.ok) return merged;
    edited.file(name, merged.bytes);
  }

  // What the copy left out of the person's file comes back where the file still points at it.
  const relations = (
    await Promise.all(
      namesOf(edited)
        .filter((name) => name.endsWith(".rels"))
        .map((name) => edited.file(name)?.async("string")),
    )
  ).join("\n");
  for (const name of namesOf(real)) {
    if (parts.has(name) || baseline.file(name) !== null || name === CALC_CHAIN) continue;
    const base = name.slice(name.lastIndexOf("/") + 1);
    const ofReal = await bytesOf(real, name);
    if (ofReal !== undefined && relations.includes(base)) edited.file(name, ofReal);
  }
  // A changed sheet may hold formulas the chain does not list, or list cells that hold none.
  if (groupChanged) edited.remove(CALC_CHAIN);
  if (real.file(CALC_CHAIN) !== null && edited.file(CALC_CHAIN) === null) {
    for (const [name, pattern] of CALC_CHAIN_REFERENCES) {
      const xml = await edited.file(name)?.async("string");
      const without = xml?.replace(pattern, "");
      if (without !== undefined && without !== xml) edited.file(name, without);
    }
  }
  return {
    ok: true,
    unchanged: !touched,
    bytes: await edited.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }),
  };
};
