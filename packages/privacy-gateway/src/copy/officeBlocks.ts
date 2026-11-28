import { decodeXml, isWellFormed } from "../deidentify/formats/ooxml.ts";
import { REDACTED_LABEL } from "../pseudonymizer.ts";
import { normalizeForVault } from "../vault.ts";
import { commonRuns, holdsStandIn } from "./merge.ts";

/**
 * One part of an Office file merged block by block (a paragraph, a cell). A block the agent left
 * alone is the person's own, with whatever the copy had removed from it; one it wrote is taken
 * only when the block it replaces lost nothing. `unsure` when blocks cannot be told apart.
 */

export type BlockKind =
  /** Paragraphs of a Word part, a table cell's paragraphs among them. */
  | "word"
  /** Paragraphs of the shapes on a slide. */
  | "slide"
  /** Cells of a sheet. */
  | "sheet";

export type BlockMerge =
  /** `changed` false: every block is as it was handed over, and `xml` is the person's own part. */
  | { readonly ok: true; readonly xml: string; readonly changed: boolean }
  | {
      readonly ok: false;
      readonly reason: "removedValues" | "movedRedaction" | "standInLeft";
      /** The person's own text at the place that could not be carried. */
      readonly where?: string;
    }
  | { readonly ok: "unsure" };

const UNSURE: BlockMerge = { ok: "unsure" };

const TAG =
  /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(\/?)([A-Za-z_][\w:.-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/gu;
const ATTRIBUTE = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu;

const localName = (name: string): string => name.slice(name.indexOf(":") + 1);

const IS_BLOCK: Readonly<Record<BlockKind | "strings", (name: string) => boolean>> = {
  word: (name) => name === "w:p",
  slide: (name) => name === "a:p",
  // A workbook's own elements are written with a prefix by some programs and without by Excel.
  sheet: (name) => localName(name) === "c",
  strings: (name) => localName(name) === "si",
};

/**
 * The part as what stands between its blocks and the blocks themselves, by turns: the even
 * places are between, the odd ones are blocks. A block inside a block (a text box's paragraph)
 * belongs to the outer one. Undefined when the blocks do not close as they open.
 */
const split = (
  xml: string,
  isBlock: (name: string) => boolean,
): ReadonlyArray<string> | undefined => {
  const units: Array<string> = [];
  let cursor = 0;
  let depth = 0;
  let start = 0;
  for (const match of xml.matchAll(TAG)) {
    const [whole, closing, name, , selfClosing] = match;
    if (name === undefined || !isBlock(name)) continue;
    const end = match.index + whole.length;
    if (closing === "/") {
      depth -= 1;
      if (depth < 0) return undefined;
      if (depth === 0) {
        units.push(xml.slice(start, end));
        cursor = end;
      }
    } else if (selfClosing === "/") {
      if (depth === 0) {
        units.push(xml.slice(cursor, match.index), whole);
        cursor = end;
      }
    } else {
      if (depth === 0) {
        units.push(xml.slice(cursor, match.index));
        start = match.index;
      }
      depth += 1;
    }
  }
  if (depth !== 0) return undefined;
  units.push(xml.slice(cursor));
  return units;
};

/** The elements of a stretch of markup in order, without what they hold. */
const skeleton = (xml: string): string => {
  let tags = "";
  for (const match of xml.matchAll(TAG)) {
    if (match[2] !== undefined) tags += `${match[1]}${match[2]}${match[4]}|`;
  }
  return tags;
};

/** The text a stretch of markup holds, read through its tags: a word typed in two runs is one. */
const plain = (xml: string): string => decodeXml(xml.replace(TAG, ""));

/** What its attributes hold. `xml:space` is set by the copy wherever a replaced word ends a run. */
const attributes = (xml: string): string => {
  const values: Array<string> = [];
  for (const tag of xml.matchAll(TAG)) {
    for (const found of (tag[3] ?? "").matchAll(ATTRIBUTE)) {
      if (found[1] !== "xml:space") values.push(decodeXml(found[2] ?? found[3] ?? ""));
    }
  }
  return values.join("\u0001");
};

/**
 * How a block is compared with the one the agent left: the way a program writes a quote or the
 * first line of the part is no change. Only ever used to say "the same": the block that goes
 * into the person's file is then their own.
 */
const comparable = (unit: string): string =>
  unit
    .replace(/^\s*<\?xml[^?]*\?>\s*/u, "")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'");

const shortened = (text: string): string | undefined => {
  const line = text.replace(/\s+/gu, " ").trim();
  if (line === "") return undefined;
  return line.length <= 140 ? line : `${line.slice(0, 139)}…`;
};

export interface BlockMergeOptions {
  /** The stand-ins of a stretch of markup turned back. The same text in a redacted chat. */
  readonly restoreMarkup: (xml: string) => string;
  /** The stand-ins of a text turned back. The same text in a redacted chat. */
  readonly restoreText: (text: string) => string;
  /** False in a redacted chat: a stand-in there is one the agent made up, and stays as written. */
  readonly restoreStandIns: boolean;
  /** A workbook's strings by number, in the person's file and in the copy as handed over. */
  readonly strings?: {
    readonly real: ReadonlyArray<string>;
    readonly baseline: ReadonlyArray<string>;
  };
}

/** The text of each of a workbook's strings, in order. Phonetic readings are not part of it. */
export const stringsOf = (xml: string | undefined): ReadonlyArray<string> => {
  const units = xml === undefined ? undefined : split(xml, IS_BLOCK.strings);
  if (units === undefined) return [];
  return units.flatMap((unit, index) =>
    index % 2 === 1 ? [plain(unit.replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/gu, ""))] : [],
  );
};

interface Cell {
  /** The cell's place, such as `B7`. */
  readonly at: string;
  /** The number of the string it points at, for a cell that holds none of its own. */
  readonly shared: number | undefined;
  readonly text: string;
  readonly formula: string;
}

const readCell = (xml: string, strings: ReadonlyArray<string>): Cell => {
  const opening = /^<[^>]*>/u.exec(xml)?.[0] ?? "";
  const attribute = (name: string): string | undefined =>
    new RegExp(`\\s${name}\\s*=\\s*"([^"]*)"`, "u").exec(opening)?.[1];
  const inner = (tag: string): string =>
    [...xml.matchAll(new RegExp(`<(?:\\w+:)?${tag}\\b[^>]*>([\\s\\S]*?)</(?:\\w+:)?${tag}>`, "gu"))]
      .map((match) => decodeXml((match[1] ?? "").replace(TAG, "")))
      .join("");
  const type = attribute("t");
  const value = inner("v");
  const shared = type === "s" && /^\d+$/u.test(value.trim()) ? Number(value) : undefined;
  return {
    at: attribute("r") ?? "",
    shared,
    text:
      shared !== undefined ? (strings[shared] ?? "") : type === "inlineStr" ? inner("is") : value,
    formula: inner("f"),
  };
};

/**
 * Merges one part. `real` is the person's part, `baseline` the copy's as it was handed over,
 * `edited` the copy's as the agent left it.
 */
export const mergeBlocks = (
  kind: BlockKind,
  sides: { readonly real: string; readonly baseline: string; readonly edited: string },
  options: BlockMergeOptions,
): BlockMerge => {
  const real = split(sides.real, IS_BLOCK[kind]);
  const baseline = split(sides.baseline, IS_BLOCK[kind]);
  const edited = split(sides.edited, IS_BLOCK[kind]);
  // The copy is the person's part with words replaced in place: block for block the same.
  if (real === undefined || baseline === undefined || edited === undefined) return UNSURE;
  if (real.length !== baseline.length) return UNSURE;
  for (let index = 0; index < real.length; index += 2) {
    if (skeleton(real[index] ?? "") !== skeleton(baseline[index] ?? "")) return UNSURE;
  }
  const norm = normalizeForVault;
  const strings = options.strings;
  const cellValue = (unit: string, table: ReadonlyArray<string>): string => {
    const cell = readCell(unit, table);
    return `${cell.formula}\u0001${cell.text}`;
  };
  /** True when the copy's block is the person's with stand-ins for values, and nothing gone. */
  const nothingRemoved = (index: number): boolean => {
    const ofReal = real[index] ?? "";
    const ofCopy = baseline[index] ?? "";
    if (ofReal === ofCopy) return true;
    if (kind === "sheet" && index % 2 === 1) {
      return (
        norm(options.restoreText(cellValue(ofCopy, strings?.baseline ?? []))) ===
        norm(cellValue(ofReal, strings?.real ?? []))
      );
    }
    return (
      norm(options.restoreText(plain(ofCopy))) === norm(plain(ofReal)) &&
      norm(options.restoreText(attributes(ofCopy))) === norm(attributes(ofReal))
    );
  };
  const where = (index: number): string | undefined => {
    if (index % 2 === 0) return undefined;
    if (kind !== "sheet") return shortened(plain(real[index] ?? ""));
    const cell = readCell(real[index] ?? "", strings?.real ?? []);
    return shortened(`${cell.at}: ${cell.text}`);
  };

  const ofCopy = baseline.map(comparable);
  const ofAgent = edited.map(comparable);
  // Two blocks that read the same in the copy and differently in the person's file, such as two
  // lines that each lost another account number: when the agent kept fewer of them than there
  // were, nothing says which one it dropped.
  const alike = new Map<string, Array<number>>();
  ofCopy.forEach((unit, index) => {
    const same = alike.get(unit);
    if (same === undefined) alike.set(unit, [index]);
    else same.push(index);
  });
  for (const [unit, places] of alike) {
    if (places.length < 2 || places.every((place) => real[place] === real[places[0] ?? 0])) {
      continue;
    }
    if (ofAgent.filter((candidate) => candidate === unit).length !== places.length) return UNSURE;
  }
  const runs = commonRuns(ofCopy, ofAgent);
  if (runs === undefined) return UNSURE;

  const merged: Array<string> = [];
  let changed = false;
  let copyAt = 0;
  let agentAt = 0;
  for (const run of [...runs, { left: baseline.length, right: edited.length, length: 0 }]) {
    const written = edited.slice(agentAt, run.right);
    const replaced = Array.from({ length: run.left - copyAt }, (_, offset) => copyAt + offset);
    if (written.some((unit) => unit !== "") || replaced.some((index) => baseline[index] !== "")) {
      changed = true;
    }
    // A block the agent took out is taken out. One it wrote in the place of another is taken
    // only when the other had nothing removed from it: what was removed is kept nowhere.
    if (written.some((unit) => unit !== "")) {
      const lost = replaced.find((index) => !nothingRemoved(index));
      if (lost !== undefined) {
        const at = where(lost);
        return { ok: false, reason: "removedValues", ...(at === undefined ? {} : { where: at }) };
      }
      if (written.some((unit) => unit.includes(REDACTED_LABEL))) {
        return { ok: false, reason: "movedRedaction" };
      }
      for (const [offset, unit] of written.entries()) {
        if (kind === "sheet" && strings !== undefined && (agentAt + offset) % 2 === 1) {
          // A cell the agent pointed at a string the copy had blanked would show what was there.
          const { shared } = readCell(unit, []);
          if (shared !== undefined && strings.real[shared] !== strings.baseline[shared]) {
            return UNSURE;
          }
        }
        const restored = options.restoreMarkup(unit);
        if (options.restoreStandIns && holdsStandIn(restored.replace(TAG, ""))) {
          return { ok: false, reason: "standInLeft" };
        }
        merged.push(restored);
      }
    }
    for (let offset = 0; offset < run.length; offset += 1) {
      merged.push(real[run.left + offset] ?? "");
    }
    copyAt = run.left + run.length;
    agentAt = run.right + run.length;
  }
  const xml = merged.join("");
  if (!changed) return { ok: true, xml: sides.real, changed: false };
  return isWellFormed(xml) ? { ok: true, xml, changed: true } : UNSURE;
};

/**
 * Merges a workbook's table of strings. Cells point into it by number, so it is merged place by
 * place: a string the agent left alone is the person's, one it wrote over or added is its own.
 * Unsure when the agent's table is shorter, or writes over a string the copy had blanked.
 */
export const mergeStrings = (
  sides: { readonly real: string; readonly baseline: string; readonly edited: string },
  options: BlockMergeOptions,
): BlockMerge => {
  const real = split(sides.real, IS_BLOCK.strings);
  const baseline = split(sides.baseline, IS_BLOCK.strings);
  const edited = split(sides.edited, IS_BLOCK.strings);
  if (real === undefined || baseline === undefined || edited === undefined) return UNSURE;
  if (real.length !== baseline.length || edited.length < baseline.length) return UNSURE;
  const merged: Array<string> = [];
  let changed = false;
  const written = (unit: string): BlockMerge | undefined => {
    if (unit.includes(REDACTED_LABEL)) return { ok: false, reason: "movedRedaction" };
    const restored = options.restoreMarkup(unit);
    if (options.restoreStandIns && holdsStandIn(restored.replace(TAG, ""))) {
      return { ok: false, reason: "standInLeft" };
    }
    merged.push(restored);
    return undefined;
  };
  // All but what closes the copy's table: the agent's may go on from there.
  for (let index = 0; index < baseline.length - 1; index += 1) {
    const ofAgent = edited[index] ?? "";
    if (comparable(ofAgent) === comparable(baseline[index] ?? "")) {
      merged.push(real[index] ?? "");
      continue;
    }
    changed = true;
    if (real[index] !== baseline[index] && index % 2 === 1) return UNSURE;
    const refusal = written(ofAgent);
    if (refusal !== undefined) return refusal;
  }
  const rest = edited.slice(baseline.length - 1);
  if (rest.length > 1) changed = true;
  for (const unit of rest) {
    const refusal = written(unit);
    if (refusal !== undefined) return refusal;
  }
  const xml = merged.join("");
  if (!changed) return { ok: true, xml: sides.real, changed: false };
  return isWellFormed(xml) ? { ok: true, xml, changed: true } : UNSURE;
};
